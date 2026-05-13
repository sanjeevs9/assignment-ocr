/**
 * Structured field extraction.
 *
 * Two-pass approach:
 *  1) Deterministic regex sweep — picks up obviously-formatted dates, money,
 *     case numbers, jurisdiction-style headers. Cheap, always available even
 *     without an LLM key, and provides "candidate hints" for pass 2.
 *  2) LLM pass — given the cleaned text + regex candidates, produces a
 *     canonical `StructuredFields` object. The LLM is instructed to *only*
 *     populate fields it can ground in the text (no fabrication) and to
 *     deduplicate / normalise the regex hints.
 *
 * If no OPENAI_API_KEY is set we just return the regex-only result, which is
 * still useful downstream.
 */
import { z } from "zod";
import { generateJson } from "../llm";
import { config } from "../config";
import type { StructuredFields } from "../types";

const DATE_RX =
  /\b(?:\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{4}[\/\-.]\d{1,2}[\/\-.]\d{1,2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{2,4}|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{2,4})\b/gi;

const MONEY_RX =
  /(?:USD|US\$|\$|INR|Rs\.?|₹|EUR|€|GBP|£)\s?[\d,]+(?:\.\d{1,2})?(?:\s?(?:million|billion|crore|lakh|lakhs))?/gi;

const CASE_NO_RX =
  /\b(?:Case|Civ\.?|Cr\.?|No\.?|Suit\s+No\.?)\s*[:\-]?\s*[A-Z0-9./()\-]{3,30}/gi;

const PROPERTY_RX =
  /\b(?:Survey|Plot|Khasra|Folio|Lot|Parcel|Block)\s*(?:No\.?\s*)?[A-Z0-9./()\-]{1,20}/gi;

const VS_RX = /\b([A-Z][A-Za-z.&'\- ]{2,40})\s+v(?:s)?\.?\s+([A-Z][A-Za-z.&'\- ]{2,40})\b/g;

export function regexCandidates(text: string) {
  const uniq = (xs: string[]) =>
    Array.from(new Set(xs.map((s) => s.trim()))).filter(Boolean);
  const parties: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = VS_RX.exec(text)) !== null) {
    parties.push(m[1].trim(), m[2].trim());
  }
  return {
    dates: uniq(text.match(DATE_RX) ?? []),
    monetary_amounts: uniq(text.match(MONEY_RX) ?? []),
    case_numbers: uniq(text.match(CASE_NO_RX) ?? []),
    property_references: uniq(text.match(PROPERTY_RX) ?? []),
    parties: uniq(parties),
  };
}

const FieldsSchema = z.object({
  parties: z.array(z.string()).optional().default([]),
  dates: z.array(z.string()).optional().default([]),
  monetary_amounts: z.array(z.string()).optional().default([]),
  case_numbers: z.array(z.string()).optional().default([]),
  property_references: z.array(z.string()).optional().default([]),
  document_kind: z.string().optional().nullable(),
  jurisdiction: z.string().optional().nullable(),
  counsel: z.array(z.string()).optional().default([]),
});

export async function extractStructure(
  text: string,
): Promise<StructuredFields> {
  const cands = regexCandidates(text);

  if (!config.hasOpenAIKey) {
    return {
      parties: cands.parties,
      dates: cands.dates,
      monetary_amounts: cands.monetary_amounts,
      case_numbers: cands.case_numbers,
      property_references: cands.property_references,
    };
  }

  // Cap input — fields almost always live in the first ~6 KB of a legal doc
  // (headers, recitals, parties, prayer). Saves tokens vs sending the full doc.
  const head = text.slice(0, 8000);

  const sys = [
    "You extract structured metadata from legal-style documents.",
    "Rules:",
    "- Only include values literally present (or trivially normalised) in the text.",
    "- If a field is not clearly supported, omit it. Do NOT guess.",
    "- Deduplicate values. Use the document's surface form where possible.",
    "- `document_kind` examples: 'title deed', 'notice of motion', 'lease', 'affidavit', 'memo', 'contract', 'complaint'. Lowercase phrase.",
  ].join("\n");

  const prompt = [
    "Regex candidates from a pre-pass (treat as hints; verify against the text and prune):",
    JSON.stringify(cands, null, 2),
    "",
    "Document text (truncated):",
    "```",
    head,
    "```",
  ].join("\n");

  try {
    const obj = await generateJson({
      schema: FieldsSchema,
      system: sys,
      prompt,
    });
    return {
      ...obj,
      document_kind: obj.document_kind ?? undefined,
      jurisdiction: obj.jurisdiction ?? undefined,
    };
  } catch (err) {
    console.warn("Structured extraction LLM failed, falling back to regex:", err);
    return {
      parties: cands.parties,
      dates: cands.dates,
      monetary_amounts: cands.monetary_amounts,
      case_numbers: cands.case_numbers,
      property_references: cands.property_references,
    };
  }
}
