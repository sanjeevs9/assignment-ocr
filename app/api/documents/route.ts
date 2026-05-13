import { NextRequest, NextResponse } from "next/server";
import { ingestDocument, listDocuments } from "@/lib/ingestion/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET() {
  return NextResponse.json({ documents: listDocuments() });
}

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const files = form.getAll("file");
  if (files.length === 0) {
    return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
  }

  const ingested = [];
  const errors: { filename: string; error: string }[] = [];

  for (const f of files) {
    if (!(f instanceof File)) continue;
    const bytes = Buffer.from(await f.arrayBuffer());
    try {
      const doc = await ingestDocument({
        filename: f.name,
        mime: f.type || "application/octet-stream",
        bytes,
      });
      ingested.push(doc);
    } catch (err) {
      errors.push({
        filename: f.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return NextResponse.json({ documents: ingested, errors });
}
