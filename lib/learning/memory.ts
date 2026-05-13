/**
 * Memory: retrieve + rank the learned-pattern bundle to inject into a new
 * draft prompt.
 *
 * Ranking score for active patterns matching the requested scope:
 *
 *     score = observations × recencyWeight(lastSeen)
 *
 * `recencyWeight` is an exponential decay with a 14-day half-life. Patterns
 * that haven't been seen in months gradually fall out of the prompt without
 * being deleted (operator can also flip `active=0` to permanently retire one).
 *
 * We take the top-K, then render them as numbered imperative rules grouped
 * by category. We also return the `AppliedPattern[]` so the draft record can
 * note which rules influenced it (audit trail / experimentation).
 */
import { getDb } from "../db";
import type {
  AppliedPattern,
  DraftType,
  PatternRecord,
  PatternCategory,
} from "../types";

const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;
const TOP_K = 10;

type Row = {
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

export function renderActivePatterns(scope: DraftType): {
  rendered: string;
  applied: AppliedPattern[];
} {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM patterns WHERE scope IN (?, 'global') AND active = 1`,
    )
    .all(scope) as Row[];

  if (rows.length === 0) return { rendered: "", applied: [] };

  const now = Date.now();
  const ranked = rows
    .map((r) => ({
      r,
      score:
        r.observations * Math.pow(0.5, (now - r.last_seen) / HALF_LIFE_MS),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K);

  // Group by category for cleaner prompt readability.
  const byCat: Record<string, string[]> = {};
  const applied: AppliedPattern[] = [];
  let counter = 1;
  for (const { r } of ranked) {
    const line = `${counter}. (${r.scope === "global" ? "global" : "from prior edits"}, ×${r.observations}) ${r.rule}`;
    if (!byCat[r.category]) byCat[r.category] = [];
    byCat[r.category].push(line);
    applied.push({ id: r.id, rule: r.rule, category: r.category });
    counter++;
  }

  const blocks: string[] = [];
  for (const cat of Object.keys(byCat)) {
    blocks.push(`### ${cat.toUpperCase()}\n${byCat[cat].join("\n")}`);
  }
  return { rendered: blocks.join("\n\n"), applied };
}

export function recordsToApplied(records: PatternRecord[]): AppliedPattern[] {
  return records.map((r) => ({ id: r.id, rule: r.rule, category: r.category }));
}
