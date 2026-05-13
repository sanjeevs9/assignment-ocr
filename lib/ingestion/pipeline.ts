/**
 * Ingestion orchestrator.
 *
 * Responsibilities:
 *  - Persist the upload to disk (under data/uploads/<docId>/<filename>).
 *  - Dispatch to the right extractor (PDF / image / docx / plain text).
 *  - Normalise the extracted text.
 *  - Run structured-field extraction.
 *  - Insert the resulting `DocumentRecord` into SQLite.
 *  - Hand off to the retrieval index to chunk + embed.
 *
 * The pipeline mutates the document's `status` field along the way so the UI
 * can show progress (`processing` → `ready` / `error`).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getDb } from "../db";
import { config } from "../config";
import { newId } from "../util";
import { log, logError, timed } from "../log";
import type { DocumentRecord, StructuredFields } from "../types";
import { extractPdf } from "./pdf";
import { extractImage } from "./image";
import { extractDocx } from "./docx";
import { extractTextFile } from "./text";
import { normalize } from "./normalize";
import { extractStructure } from "./structure";
import { indexDocument } from "../retrieval/index_doc";

export type IngestInput = {
  filename: string;
  mime: string;
  bytes: Buffer;
};

export async function ingestDocument(input: IngestInput): Promise<DocumentRecord> {
  const id = newId("doc");
  log("ingest", "start", {
    id,
    filename: input.filename,
    mime: input.mime,
    bytes: input.bytes.length,
  });

  const docDir = path.join(config.uploadDir, id);
  await fs.mkdir(docDir, { recursive: true });
  const filePath = path.join(docDir, input.filename);
  await fs.writeFile(filePath, input.bytes);
  log("ingest", "file persisted", { id, filePath });

  const db = getDb();
  const now = Date.now();
  db.prepare(
    `INSERT INTO documents (id, filename, mime, size, uploaded_at, status)
     VALUES (?, ?, ?, ?, ?, 'processing')`,
  ).run(id, input.filename, input.mime, input.bytes.length, now);

  try {
    const { text, pageCount, ocrUsed, ocrConfidence } = await timed(
      "ingest",
      "extract",
      () => extractByMime(filePath, input.mime, input.filename),
      { id, mime: input.mime },
    );
    log("ingest", "extract result", {
      id,
      textLen: text.length,
      pageCount,
      ocrUsed,
      ocrConfidence,
    });

    const cleaned = normalize(text);
    log("ingest", "normalize done", { id, textLen: cleaned.length });

    const structured: StructuredFields = await timed(
      "ingest",
      "structure",
      () => extractStructure(cleaned),
      { id },
    );
    log("ingest", "structure result", {
      id,
      parties: structured.parties?.length ?? 0,
      dates: structured.dates?.length ?? 0,
      money: structured.monetary_amounts?.length ?? 0,
      caseNumbers: structured.case_numbers?.length ?? 0,
      documentKind: structured.document_kind ?? null,
    });

    db.prepare(
      `UPDATE documents SET status='ready', extracted_text=?, page_count=?,
       structured=?, ocr_used=?, ocr_confidence=? WHERE id=?`,
    ).run(
      cleaned,
      pageCount,
      JSON.stringify(structured),
      ocrUsed ? 1 : 0,
      ocrConfidence,
      id,
    );

    await timed("ingest", "index", () => indexDocument(id, cleaned), { id });

    log("ingest", "ready", { id });
    return loadDocument(id)!;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(`UPDATE documents SET status='error', error=? WHERE id=?`).run(
      msg,
      id,
    );
    logError("ingest", "failed", err, { id });
    throw err;
  }
}

async function extractByMime(
  filePath: string,
  mime: string,
  filename: string,
): Promise<{
  text: string;
  pageCount: number;
  ocrUsed: boolean;
  ocrConfidence: number | null;
}> {
  const ext = path.extname(filename).toLowerCase();

  if (mime === "application/pdf" || ext === ".pdf") {
    const r = await extractPdf(filePath);
    return {
      text: r.text,
      pageCount: r.pageCount,
      ocrUsed: r.ocrPages > 0,
      ocrConfidence: r.ocrConfidence,
    };
  }

  if (mime.startsWith("image/") || [".png", ".jpg", ".jpeg", ".tiff", ".tif", ".webp"].includes(ext)) {
    const r = await extractImage(filePath);
    return {
      text: r.text,
      pageCount: 1,
      ocrUsed: true,
      ocrConfidence: r.confidence,
    };
  }

  if (
    mime ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    ext === ".docx"
  ) {
    const t = await extractDocx(filePath);
    return { text: t, pageCount: 1, ocrUsed: false, ocrConfidence: null };
  }

  // Default — plain text / .txt / .md / unknown text
  const t = await extractTextFile(filePath);
  return { text: t, pageCount: 1, ocrUsed: false, ocrConfidence: null };
}

export function loadDocument(id: string): DocumentRecord | null {
  const row = getDb()
    .prepare(`SELECT * FROM documents WHERE id = ?`)
    .get(id) as RawDoc | undefined;
  return row ? rowToDoc(row) : null;
}

export function listDocuments(): DocumentRecord[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM documents ORDER BY uploaded_at DESC`,
    )
    .all() as RawDoc[];
  return rows.map(rowToDoc);
}

export function deleteDocument(id: string) {
  const db = getDb();
  db.prepare(`DELETE FROM chunks WHERE document_id = ?`).run(id);
  db.prepare(`DELETE FROM documents WHERE id = ?`).run(id);
}

type RawDoc = {
  id: string;
  filename: string;
  mime: string;
  size: number;
  uploaded_at: number;
  status: DocumentRecord["status"];
  extracted_text: string | null;
  page_count: number | null;
  structured: string | null;
  ocr_used: number;
  ocr_confidence: number | null;
  error: string | null;
};

function rowToDoc(r: RawDoc): DocumentRecord {
  return {
    id: r.id,
    filename: r.filename,
    mime: r.mime,
    size: r.size,
    uploadedAt: r.uploaded_at,
    status: r.status,
    extractedText: r.extracted_text,
    pageCount: r.page_count,
    structured: r.structured ? JSON.parse(r.structured) : null,
    ocrUsed: r.ocr_used === 1,
    ocrConfidence: r.ocr_confidence,
    error: r.error,
  };
}
