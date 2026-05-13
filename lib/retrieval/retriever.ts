/**
 * Hybrid retriever.
 *
 * Given a query and a set of document IDs:
 *  1) Pull the chunk rows + their embeddings out of SQLite.
 *  2) Score each chunk with BM25 (sparse, lexical) and cosine similarity
 *     against the embedded query (dense, semantic).
 *  3) Fuse the two rankings with Reciprocal Rank Fusion (k=60). RRF is
 *     a well-behaved default — it doesn't require score normalisation
 *     and gracefully handles cases where one ranker is uninformative.
 *
 * The retriever is the *only* path drafting code uses to acquire evidence.
 * Returned `ScoredChunk`s carry their BM25 + dense components so the UI
 * (and tests) can inspect why each chunk was selected.
 */
import { getDb, bufferToFloatArray } from "../db";
import type { Chunk, ScoredChunk } from "../types";
import { cosine } from "../util";
import { log, timed } from "../log";
import { embedOne } from "./embeddings";
import { Bm25 } from "./bm25";

export type RetrieveOptions = {
  topK?: number;
  /** Reciprocal Rank Fusion smoothing parameter. */
  rrfK?: number;
};

type ChunkRow = {
  id: string;
  document_id: string;
  chunk_index: number;
  text: string;
  page: number | null;
  start_char: number;
  end_char: number;
  embedding: Buffer | null;
};

export async function retrieve(
  query: string,
  documentIds: string[],
  opts: RetrieveOptions = {},
): Promise<ScoredChunk[]> {
  const topK = opts.topK ?? 8;
  const rrfK = opts.rrfK ?? 60;
  if (documentIds.length === 0 || !query.trim()) return [];

  log("retrieve", "start", {
    query,
    docs: documentIds.length,
    topK,
    rrfK,
  });

  const db = getDb();
  const placeholders = documentIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT * FROM chunks WHERE document_id IN (${placeholders})
       ORDER BY document_id, chunk_index`,
    )
    .all(...documentIds) as ChunkRow[];

  if (rows.length === 0) {
    log("retrieve", "no chunks for documents", { docs: documentIds.length });
    return [];
  }
  log("retrieve", "loaded chunks", { rows: rows.length });

  const chunks: Chunk[] = rows.map((r) => ({
    id: r.id,
    documentId: r.document_id,
    chunkIndex: r.chunk_index,
    text: r.text,
    page: r.page,
    startChar: r.start_char,
    endChar: r.end_char,
  }));

  // BM25 over the chunk corpus.
  const bm25 = new Bm25(chunks.map((c) => ({ id: c.id, text: c.text })));
  const bmHits = bm25.search(query, Math.max(topK * 4, 24));
  const bmRank = new Map<string, number>();
  bmHits.forEach((h, i) => bmRank.set(h.id, i));
  const bmScores = new Map(bmHits.map((h) => [h.id, h.score]));
  log("retrieve", "bm25 done", { hits: bmHits.length });

  // Dense cosine over embedded chunks.
  const qv = await timed("retrieve", "embed query", () => embedOne(query));
  const denseScored: { id: string; score: number }[] = [];
  for (const r of rows) {
    if (!r.embedding) continue;
    const v = bufferToFloatArray(r.embedding);
    denseScored.push({ id: r.id, score: cosine(qv, v) });
  }
  denseScored.sort((a, b) => b.score - a.score);
  const denseRank = new Map<string, number>();
  denseScored.forEach((h, i) => denseRank.set(h.id, i));
  const denseScores = new Map(denseScored.map((d) => [d.id, d.score]));
  log("retrieve", "dense done", { scored: denseScored.length });

  // Reciprocal Rank Fusion
  const fused = new Map<string, number>();
  const addRrf = (id: string, rank?: number) => {
    if (rank === undefined) return;
    fused.set(id, (fused.get(id) ?? 0) + 1 / (rrfK + rank + 1));
  };
  const universe = new Set<string>([...bmRank.keys(), ...denseRank.keys()]);
  for (const id of universe) {
    addRrf(id, bmRank.get(id));
    addRrf(id, denseRank.get(id));
  }

  const byId = new Map(chunks.map((c) => [c.id, c] as const));
  const final: ScoredChunk[] = Array.from(fused.entries())
    .map(([id, score]) => {
      const c = byId.get(id)!;
      return {
        ...c,
        score,
        bm25Score: bmScores.get(id) ?? 0,
        denseScore: denseScores.get(id) ?? 0,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  log("retrieve", "fused", { universe: universe.size, returned: final.length });
  return final;
}

/** Convenience for "give me everything for these documents" (small docs). */
export function getAllChunks(documentIds: string[]): Chunk[] {
  if (documentIds.length === 0) return [];
  const db = getDb();
  const placeholders = documentIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id, document_id, chunk_index, text, page, start_char, end_char
       FROM chunks WHERE document_id IN (${placeholders})
       ORDER BY document_id, chunk_index`,
    )
    .all(...documentIds) as Omit<ChunkRow, "embedding">[];
  return rows.map((r) => ({
    id: r.id,
    documentId: r.document_id,
    chunkIndex: r.chunk_index,
    text: r.text,
    page: r.page,
    startChar: r.start_char,
    endChar: r.end_char,
  }));
}
