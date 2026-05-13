/**
 * Draft generation orchestrator.
 *
 * Flow:
 *  1) For the requested draft type, fire a small bouquet of anchor queries
 *     plus the operator's free-text instructions through the hybrid
 *     retriever. Dedup + cap to N evidence chunks.
 *  2) Number the chunks [C1]..[Cn] and serialise them into the prompt
 *     together with the system rules from `prompts.ts`.
 *  3) Pull the active learned-pattern bundle for this draft type and inject
 *     it as additional rules above the standing scaffold.
 *  4) Call the LLM, persist the resulting draft + evidence map, and return.
 *
 * The evidence map is what makes claim-level inspection work in the UI:
 * given any [C#] in the rendered draft, we can map it back to the chunk that
 * supported it, including the source document and char offsets.
 */
import { getDb } from "../db";
import { newId } from "../util";
import { log, timed } from "../log";
import { retrieve } from "../retrieval/retriever";
import { generateText } from "../llm";
import type {
  DraftRecord,
  DraftType,
  EvidenceMap,
  AppliedPattern,
  ScoredChunk,
} from "../types";
import { specFor } from "./prompts";
import { renderActivePatterns } from "../learning/memory";

export type GenerateDraftInput = {
  draftType: DraftType;
  documentIds: string[];
  instructions?: string;
  topK?: number;
};

export type GenerateDraftResult = {
  draft: DraftRecord;
  evidence: ScoredChunk[];
};

export async function generateDraft(
  input: GenerateDraftInput,
): Promise<GenerateDraftResult> {
  if (input.documentIds.length === 0) {
    throw new Error("At least one document is required.");
  }

  log("draft", "start", {
    draftType: input.draftType,
    docs: input.documentIds.length,
    instructions: input.instructions?.trim() ? "yes" : "none",
    topK: input.topK,
  });

  const spec = specFor(input.draftType);
  const allQueries = [...spec.anchorQueries];
  if (input.instructions?.trim()) allQueries.unshift(input.instructions.trim());
  log("draft", "anchors prepared", { anchors: allQueries.length });

  // Union the per-anchor retrievals; dedup by chunk id; keep top-N by best
  // RRF score across anchors.
  const seen = new Map<string, ScoredChunk>();
  await timed(
    "draft",
    "retrieve evidence",
    async () => {
      for (const q of allQueries) {
        const hits = await retrieve(q, input.documentIds, {
          topK: input.topK ?? 6,
        });
        for (const h of hits) {
          const prev = seen.get(h.id);
          if (!prev || h.score > prev.score) seen.set(h.id, h);
        }
      }
    },
    { anchors: allQueries.length },
  );
  const evidence = Array.from(seen.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, input.topK ?? 12);
  log("draft", "evidence selected", { chunks: evidence.length });

  // Build the citation block and evidence map.
  const evidenceMap: EvidenceMap = {};
  const blocks: string[] = [];
  evidence.forEach((c, i) => {
    const tag = `C${i + 1}`;
    evidenceMap[tag] = c.id;
    blocks.push(`[${tag}] ${c.text}`);
  });

  // Learned patterns scoped to this draft type + global.
  const { rendered: patternBlock, applied } = renderActivePatterns(input.draftType);
  log("draft", "patterns applied", { count: applied.length });

  const sysParts = [spec.systemPrompt];
  if (patternBlock) {
    sysParts.push(
      `\nOPERATOR-LEARNED RULES (mined from prior edits — apply in addition to the grounding rules):\n${patternBlock}`,
    );
  }

  const userParts: string[] = [
    `draft_type: ${input.draftType}`,
    input.instructions?.trim()
      ? `Operator instructions: ${input.instructions.trim()}`
      : "Operator instructions: (none — produce the standard draft)",
    "",
    "Evidence (cite by exact tag, e.g. [C2]; do NOT introduce new C-numbers):",
    blocks.join("\n\n") || "(no evidence retrieved)",
  ];

  const content = await timed("draft", "llm generate", () =>
    generateText({
      system: sysParts.join("\n"),
      prompt: userParts.join("\n"),
      temperature: 0.2,
      maxTokens: 1800,
    }),
  );
  log("draft", "llm output", { chars: content.length });

  // Persist.
  const db = getDb();
  const id = newId("dft");
  const now = Date.now();
  db.prepare(
    `INSERT INTO drafts (id, draft_type, instructions, document_ids, content, evidence, patterns_applied, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.draftType,
    input.instructions ?? null,
    JSON.stringify(input.documentIds),
    content,
    JSON.stringify(evidenceMap),
    JSON.stringify(applied),
    now,
  );

  const draft: DraftRecord = {
    id,
    draftType: input.draftType,
    instructions: input.instructions ?? null,
    documentIds: input.documentIds,
    content,
    evidence: evidenceMap,
    patternsApplied: applied,
    createdAt: now,
    editedContent: null,
    editedAt: null,
  };

  log("draft", "persisted", { id, evidence: evidence.length });
  return { draft, evidence };
}

type DraftRow = {
  id: string;
  draft_type: DraftType;
  instructions: string | null;
  document_ids: string;
  content: string;
  evidence: string;
  patterns_applied: string | null;
  created_at: number;
  edited_content: string | null;
  edited_at: number | null;
};

export function loadDraft(id: string): DraftRecord | null {
  const row = getDb()
    .prepare(`SELECT * FROM drafts WHERE id = ?`)
    .get(id) as DraftRow | undefined;
  return row ? rowToDraft(row) : null;
}

export function listDraftsFor(documentIds: string[]): DraftRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM drafts ORDER BY created_at DESC`)
    .all() as DraftRow[];
  const setOfDocs = new Set(documentIds);
  return rows
    .map(rowToDraft)
    .filter((d) =>
      documentIds.length === 0
        ? true
        : d.documentIds.some((id) => setOfDocs.has(id)),
    );
}

function rowToDraft(row: DraftRow): DraftRecord {
  return {
    id: row.id,
    draftType: row.draft_type,
    instructions: row.instructions,
    documentIds: JSON.parse(row.document_ids),
    content: row.content,
    evidence: JSON.parse(row.evidence),
    patternsApplied: row.patterns_applied
      ? (JSON.parse(row.patterns_applied) as AppliedPattern[])
      : [],
    createdAt: row.created_at,
    editedContent: row.edited_content,
    editedAt: row.edited_at,
  };
}

/**
 * Inspect citations in a generated draft and return the resolution map plus
 * any "broken" tags (cited but absent from the evidence we provided). Used
 * for evaluation metrics and for the UI's evidence inspector.
 */
export function inspectCitations(draft: DraftRecord) {
  const tags = new Set(
    Array.from(draft.content.matchAll(/\[C(\d+)\]/g)).map((m) => `C${m[1]}`),
  );
  const resolved: { tag: string; chunkId: string }[] = [];
  const broken: string[] = [];
  for (const tag of tags) {
    const chunkId = draft.evidence[tag];
    if (chunkId) resolved.push({ tag, chunkId });
    else broken.push(tag);
  }
  return {
    resolved,
    broken,
    citationCount: tags.size,
    citationDensity: tags.size / Math.max(1, draft.content.split(/[.!?]\s/).length),
  };
}
