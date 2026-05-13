import { NextRequest, NextResponse } from "next/server";
import { listPatterns, setPatternActive } from "@/lib/learning/patterns";
import { DRAFT_TYPES, type DraftType } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");
  const scopeIn =
    scope === "global" || (scope && DRAFT_TYPES.includes(scope as DraftType))
      ? (scope as DraftType | "global")
      : undefined;
  return NextResponse.json({ patterns: listPatterns(scopeIn) });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json();
  if (!body?.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  setPatternActive(body.id, Boolean(body.active));
  return NextResponse.json({ ok: true });
}
