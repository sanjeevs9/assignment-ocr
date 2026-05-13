/**
 * Pattern extraction + reinforcement.
 *
 * Given a diff between the model-generated draft and the operator-edited
 * final, we ask the LLM to mine REUSABLE patterns (one rule per change-type)
 * categorised across style/structure/content/phrasing/citation.
 *
 * We then deduplicate against the existing pattern store:
 *  - If a new rule fuzzy-matches an existing rule for the same scope/category
 *    (Dice coefficient on token bigrams ≥ 0.78), we *reinforce* — bump the
 *    observation count, refresh last_seen, and append the new example.
 *  - Otherwise we insert a new active pattern.
 *
 * This gives us a real online-learning loop: rules accumulate observations
 * across edits, so we can rank by recurrence and inject the highest-signal
 * rules into future drafts.
 */
import { z } from "zod";
import { generateJson } from "../llm";
import { getDb } from "../db";
import { newId } from "../util";
import {
  PATTERN_CATEGORIES,
  type DiffSummary,
  type DraftType,
  type PatternCategory,
  type PatternRecord,
} from "../types";
import { renderDiffForPrompt } from "./render";

const RawPatternSchema = z.object({
  patterns: z
    .array(
      z.object({
        category: z.enum(["style", "structure", "content", "phrasing", "citation"]),
        rule: z.string().min(6),
        examples: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});

// Zod's `.default([])` makes the *output* type non-optional, but `z.infer`
// still narrows examples to `string[] | undefined` in some TS versions. We
// state the public-facing shape explicitly to avoid that ambiguity at the
// API boundary between extractPatterns and commitPatterns.
type ExtractedPattern = {
  category: "style" | "structure" | "content" | "phrasing" | "citation";
  rule: string;
  examples: string[];
};

const META_SYS = `
You are analysing how an experienced legal operator edited an AI-generated draft. Your job is to surface REUSABLE patterns that should improve future drafts of the same type.

Categories:
- style: tone, register, voice ("use third person", "avoid hedging")
- structure: section order, headings, list-vs-paragraph
- content: what to include or omit ("always include relief sought")
- phrasing: specific word/phrase preferences ("write 'movant' not 'plaintiff' in motion summaries")
- citation: how source material is referenced

Strict rules:
- Only surface patterns that would plausibly apply to FUTURE drafts. Skip one-off corrections (typos, single-document specifics like a party's name).
- Each rule is an imperative sentence aimed at the next draft: "Use X.", "Avoid Y.", "Add a section called Z after the Facts.".
- If the edit was trivial (typo, whitespace, single-character punctuation fix), return an empty patterns array.
- Maximum 5 patterns per edit. Prefer fewer, higher-signal patterns over many low-signal ones.

Output JSON matching the schema.
`.trim();

export async function extractPatterns(opts: {
  original: string;
  edited: string;
  diff: DiffSummary;
  draftType: DraftType;
}): Promise<ExtractedPattern[]> {
  if (opts.diff.similarity >= 0.995) return []; // ~no change
  const meaningful =
    opts.diff.addedSentences.length + opts.diff.removedSentences.length;
  if (meaningful === 0) return [];

  const prompt = [
    `draft_type: ${opts.draftType}`,
    `Similarity (1.0 = identical): ${opts.diff.similarity.toFixed(3)}`,
    "",
    renderDiffForPrompt(opts.diff, { maxSentences: 30 }),
  ].join("\n");

  const obj = await generateJson({
    schema: RawPatternSchema,
    system: META_SYS,
    prompt,
  });
  return (obj.patterns ?? []).map((p) => ({
    category: p.category,
    rule: p.rule,
    examples: p.examples ?? [],
  }));
}

/**
 * Insert or reinforce extracted patterns. Returns the persisted records (so
 * the caller can show "these patterns will be applied going forward").
 */
type PatternRow = {
  id: string;
  category: PatternCategory;
  rule: string;
  scope: string;
  examples: string;
  observations: number;
  last_seen: number;
  created_at: number;
  active: number;
};

export function commitPatterns(
  extracted: ExtractedPattern[],
  scope: DraftType | "global",
): PatternRecord[] {
  if (extracted.length === 0) return [];
  const db = getDb();
  const now = Date.now();

  const existing = db
    .prepare(
      `SELECT * FROM patterns WHERE scope IN (?, 'global') AND active = 1`,
    )
    .all(scope) as PatternRow[];

  const out: PatternRecord[] = [];

  for (const p of extracted) {
    if (!PATTERN_CATEGORIES.includes(p.category as PatternCategory)) continue;
    const candidate = existing.filter(
      (e) => e.category === p.category && e.scope === scope,
    );
    const match = candidate.find(
      (e) => dice(e.rule, p.rule) >= 0.78 || stripCase(e.rule) === stripCase(p.rule),
    );

    if (match) {
      const mergedExamples = mergeExamples(
        JSON.parse(match.examples) as string[],
        p.examples ?? [],
      );
      db.prepare(
        `UPDATE patterns SET observations = observations + 1,
         last_seen = ?, examples = ? WHERE id = ?`,
      ).run(now, JSON.stringify(mergedExamples), match.id);
      const refreshed = db
        .prepare(`SELECT * FROM patterns WHERE id = ?`)
        .get(match.id) as PatternRow;
      out.push(rowToPattern(refreshed));
      continue;
    }

    const id = newId("pat");
    db.prepare(
      `INSERT INTO patterns (id, category, rule, scope, examples, observations, last_seen, created_at, active)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, 1)`,
    ).run(id, p.category, p.rule, scope, JSON.stringify(p.examples ?? []), now, now);
    const row = db
      .prepare(`SELECT * FROM patterns WHERE id = ?`)
      .get(id) as PatternRow;
    out.push(rowToPattern(row));
  }

  return out;
}

export function listPatterns(scope?: DraftType | "global"): PatternRecord[] {
  const db = getDb();
  const rows = scope
    ? (db
        .prepare(
          `SELECT * FROM patterns WHERE scope IN (?, 'global') ORDER BY observations DESC, last_seen DESC`,
        )
        .all(scope) as PatternRow[])
    : (db
        .prepare(`SELECT * FROM patterns ORDER BY observations DESC, last_seen DESC`)
        .all() as PatternRow[]);
  return rows.map(rowToPattern);
}

export function setPatternActive(id: string, active: boolean) {
  getDb()
    .prepare(`UPDATE patterns SET active = ? WHERE id = ?`)
    .run(active ? 1 : 0, id);
}

function rowToPattern(r: PatternRow): PatternRecord {
  return {
    id: r.id,
    category: r.category,
    rule: r.rule,
    scope: r.scope as PatternRecord["scope"],
    examples: JSON.parse(r.examples) as string[],
    observations: r.observations,
    lastSeen: r.last_seen,
    createdAt: r.created_at,
    active: r.active === 1,
  };
}

// ---- Similarity helpers -----------------------------------------------------

function stripCase(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

function bigrams(s: string): Set<string> {
  const t = stripCase(s);
  const set = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
  return set;
}

/** Dice coefficient on character bigrams. Cheap, no dependencies, decent for short imperative rules. */
function dice(a: string, b: string): number {
  if (!a || !b) return 0;
  const A = bigrams(a);
  const B = bigrams(b);
  if (A.size + B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

function mergeExamples(existing: string[], incoming: string[]): string[] {
  const seen = new Set(existing.map((s) => s.trim()));
  const out = [...existing];
  for (const e of incoming) {
    const t = e.trim();
    if (t && !seen.has(t)) {
      out.push(t);
      seen.add(t);
    }
  }
  // Cap examples per pattern to avoid bloat.
  return out.slice(-5);
}
