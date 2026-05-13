import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { submitOperatorEdit } from "@/lib/learning/loop";

export const runtime = "nodejs";
export const maxDuration = 120;

const Schema = z.object({
  editedContent: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await req.json();
  const parsed = Schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const result = await submitOperatorEdit({
    draftId: id,
    editedContent: parsed.data.editedContent,
  });
  return NextResponse.json(result);
}
