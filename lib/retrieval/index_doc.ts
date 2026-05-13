/**
 * Index a document: chunk it, embed each chunk, and persist both the chunk
 * rows and their embeddings (as Float32Array BLOBs) in SQLite.
 *
 * Idempotent: rerunning for the same document_id drops existing chunks and
 * re-embeds. This is what we want during dev / re-ingest.
 */
import { getDb, floatArrayToBuffer } from "../db";
import { newId } from "../util";
import { log, timed } from "../log";
import { chunk } from "./chunker";
import { embed } from "./embeddings";

export async function indexDocument(documentId: string, text: string) {
  const db = getDb();
  db.prepare(`DELETE FROM chunks WHERE document_id = ?`).run(documentId);

  const specs = chunk(text);
  log("index", "chunked", { documentId, chunks: specs.length });
  if (specs.length === 0) return;

  const vectors = await timed(
    "index",
    "embed",
    () => embed(specs.map((s) => s.text)),
    { documentId, count: specs.length },
  );

  const insert = db.prepare(
    `INSERT INTO chunks (id, document_id, chunk_index, text, page, start_char, end_char, embedding)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const tx = db.transaction(() => {
    specs.forEach((s, i) => {
      insert.run(
        newId("ch"),
        documentId,
        i,
        s.text,
        s.page,
        s.startChar,
        s.endChar,
        floatArrayToBuffer(vectors[i]),
      );
    });
  });
  tx();
  log("index", "persisted", { documentId, chunks: specs.length });
}
