import { NextRequest, NextResponse } from "next/server";
import { loadDocument, deleteDocument } from "@/lib/ingestion/pipeline";
import { getAllChunks } from "@/lib/retrieval/retriever";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const doc = loadDocument(id);
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const chunks = getAllChunks([id]).map(({ id, chunkIndex, text, startChar, endChar }) => ({
    id,
    chunkIndex,
    text,
    startChar,
    endChar,
  }));
  return NextResponse.json({ document: doc, chunks });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  deleteDocument(id);
  return NextResponse.json({ ok: true });
}
