/**
 * Bulk-ingest the shipped sample documents under `samples/documents/`.
 *
 * Exposes the same behaviour as `npm run seed` so reviewers can populate the
 * workbench with one click from the UI. Re-running adds fresh copies (each
 * call assigns a new document id); wipe `./data/` to start clean.
 */
import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import { ingestDocument } from "@/lib/ingestion/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

const SAMPLES_DIR = path.join(process.cwd(), "samples", "documents");

function mimeFor(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".pdf":
      return "application/pdf";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".tif":
    case ".tiff":
      return "image/tiff";
    case ".webp":
      return "image/webp";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".md":
      return "text/markdown";
    default:
      return "text/plain";
  }
}

export async function POST() {
  let files: string[];
  try {
    files = await fs.readdir(SAMPLES_DIR);
  } catch (err) {
    return NextResponse.json(
      {
        error: "samples/documents/ not found on disk",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500 },
    );
  }

  files.sort();
  const ingested = [];
  const errors: { filename: string; error: string }[] = [];

  for (const f of files) {
    const full = path.join(SAMPLES_DIR, f);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat?.isFile()) continue;
    try {
      const bytes = await fs.readFile(full);
      const doc = await ingestDocument({
        filename: f,
        mime: mimeFor(f),
        bytes,
      });
      ingested.push(doc);
    } catch (err) {
      errors.push({
        filename: f,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return NextResponse.json({ ingested: ingested.length, documents: ingested, errors });
}
