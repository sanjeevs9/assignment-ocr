import { NextRequest, NextResponse } from "next/server";
import { loadDraft, inspectCitations } from "@/lib/generation/drafter";
import { getDb } from "@/lib/db";
import type { Chunk } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const draft = loadDraft(id);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Resolve cited chunks with full text + source filename for the evidence panel.
  const inspection = inspectCitations(draft);
  const evidenceMap = draft.evidence;
  const chunkIds = Array.from(new Set(Object.values(evidenceMap)));
  type Row = {
    id: string;
    document_id: string;
    chunk_index: number;
    text: string;
    start_char: number;
    end_char: number;
  };
  type DocRow = { id: string; filename: string };
  const db = getDb();
  const chunks =
    chunkIds.length > 0
      ? (db
          .prepare(
            `SELECT id, document_id, chunk_index, text, start_char, end_char
             FROM chunks WHERE id IN (${chunkIds.map(() => "?").join(",")})`,
          )
          .all(...chunkIds) as Row[])
      : [];
  const docIds = Array.from(new Set(chunks.map((c) => c.document_id)));
  const docRows =
    docIds.length > 0
      ? (db
          .prepare(
            `SELECT id, filename FROM documents WHERE id IN (${docIds.map(() => "?").join(",")})`,
          )
          .all(...docIds) as DocRow[])
      : [];
  const docFilenames = new Map(docRows.map((d) => [d.id, d.filename]));

  const evidence = Object.entries(evidenceMap).map(([tag, chunkId]) => {
    const c = chunks.find((x) => x.id === chunkId);
    if (!c) return { tag, chunkId, missing: true };
    return {
      tag,
      chunkId,
      documentId: c.document_id,
      documentFilename: docFilenames.get(c.document_id) ?? c.document_id,
      chunkIndex: c.chunk_index,
      text: c.text,
      startChar: c.start_char,
      endChar: c.end_char,
    };
  });

  return NextResponse.json({ draft, inspection, evidence });
}
