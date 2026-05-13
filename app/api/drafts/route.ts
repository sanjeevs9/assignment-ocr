import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { generateDraft, listDraftsFor } from "@/lib/generation/drafter";
import { DRAFT_TYPES, type DraftType } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const GenerateSchema = z.object({
  draftType: z.enum(DRAFT_TYPES as [string, ...string[]]),
  documentIds: z.array(z.string()).min(1),
  instructions: z.string().optional(),
  topK: z.number().int().positive().max(20).optional(),
});

export async function POST(req: NextRequest) {
  const body = await req.json();
  const parsed = GenerateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const result = await generateDraft({
    draftType: parsed.data.draftType as DraftType,
    documentIds: parsed.data.documentIds,
    instructions: parsed.data.instructions,
    topK: parsed.data.topK,
  });
  return NextResponse.json({
    draft: result.draft,
    evidence: result.evidence,
  });
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const docIds = url.searchParams.getAll("documentId");
  return NextResponse.json({ drafts: listDraftsFor(docIds) });
}
