/**
 * Per-draft-type prompts and retrieval anchors.
 *
 * Each draft type gets:
 *  - `anchorQueries`: 3–5 short retrieval queries used to surface the right
 *    chunks before we hand them to the LLM. Mixing several anchors gives
 *    better recall than a single broad query.
 *  - `systemPrompt`: the structural/style scaffold for the draft.
 *  - `userPromptTemplate`: how the evidence + instructions are presented.
 *
 * The `systemPrompt` is intentionally strict on grounding: the model is told
 * to cite or abstain, and the appendix format is fixed so reviewers can
 * inspect "which evidence supported which claim" deterministically.
 */
import type { DraftType } from "../types";

type DraftSpec = {
  anchorQueries: string[];
  systemPrompt: string;
  outline: string;
};

const SHARED_GROUNDING_RULES = `
GROUNDING RULES — these are non-negotiable:
1. Every factual assertion MUST be backed by an inline citation tag like [C3] that refers to a numbered evidence excerpt provided in the user message.
2. Do NOT invent facts, parties, dates, dollar amounts, statute numbers, or property identifiers. If something is not in the evidence, write "not stated in documents" rather than guessing.
3. If the evidence is ambiguous or conflicting, flag the conflict in a single bracketed note like "[CONFLICT: C2 says X; C5 says Y]".
4. Tone: precise, neutral, lawyer-readable. Avoid hedging language ("perhaps", "might be") unless the underlying evidence itself hedges.
5. End the draft with a "## Sources" section listing each [C#] used and the one-line excerpt it supports.

OUTPUT FORMAT — markdown. No preamble before the first heading.
`.trim();

const SPECS: Record<DraftType, DraftSpec> = {
  case_fact_summary: {
    anchorQueries: [
      "parties names plaintiff defendant petitioner respondent",
      "what happened timeline events facts background",
      "claims causes of action allegations",
      "relief sought damages remedy prayer",
      "case number court jurisdiction filing date",
    ],
    outline:
      "## Parties\n## Background Facts\n## Claims / Causes of Action\n## Relief Sought\n## Procedural Status\n## Sources",
    systemPrompt: `You are a senior litigation associate at Pearson Specter Litt drafting a CASE FACT SUMMARY for partner review.

Produce a structured summary with these sections (use exactly these headings):
## Parties
## Background Facts
## Claims / Causes of Action
## Relief Sought
## Procedural Status
## Sources

Each section should be tight: 2–6 short bullets where appropriate; never restate the evidence verbatim.

${SHARED_GROUNDING_RULES}`,
  },
  title_review: {
    anchorQueries: [
      "property description survey plot lot parcel",
      "owner of record title holder",
      "encumbrance mortgage lien charge",
      "chain of title transfer deed",
      "easement covenant restriction",
    ],
    outline:
      "## Property Description\n## Current Owner of Record\n## Chain of Title\n## Encumbrances & Charges\n## Easements / Restrictions\n## Open Issues for Counsel\n## Sources",
    systemPrompt: `You are a real-estate associate drafting a TITLE REVIEW SUMMARY for partner review.

Produce a structured summary with these sections (use exactly these headings):
## Property Description
## Current Owner of Record
## Chain of Title
## Encumbrances & Charges
## Easements / Restrictions
## Open Issues for Counsel
## Sources

Be precise about property identifiers. If multiple parcels exist, list each.

${SHARED_GROUNDING_RULES}`,
  },
  notice_summary: {
    anchorQueries: [
      "notice issued sender recipient",
      "demand deadline payment compliance",
      "statutory basis section act",
      "consequences of non-compliance",
      "date of notice service",
    ],
    outline:
      "## Notice Overview\n## Sender / Recipient\n## Demands & Deadlines\n## Asserted Legal Basis\n## Recommended Response\n## Sources",
    systemPrompt: `You are an associate drafting a NOTICE SUMMARY (e.g., legal notice, demand letter, statutory notice) for partner review.

Produce a structured summary with these sections (use exactly these headings):
## Notice Overview
## Sender / Recipient
## Demands & Deadlines
## Asserted Legal Basis
## Recommended Response
## Sources

Be especially careful with dates and deadlines — note both the date issued and the response window.

${SHARED_GROUNDING_RULES}`,
  },
  document_checklist: {
    anchorQueries: [
      "exhibit annexure attachment schedule",
      "supporting documents enclosures",
      "affidavit certificate proof",
      "produce supply attached herewith",
      "must submit required documents",
    ],
    outline:
      "## Documents Referenced\n## Documents Confirmed Present\n## Documents Missing / Not Located\n## Recommendations\n## Sources",
    systemPrompt: `You are an associate building a DOCUMENT CHECKLIST for partner review.

Produce a structured checklist with these sections (use exactly these headings):
## Documents Referenced
## Documents Confirmed Present
## Documents Missing / Not Located
## Recommendations
## Sources

For each item under "Documents Referenced" use a checkbox-style bullet ("- [ ] Item name [C#]"). The "Confirmed Present" section should use "- [x]".

${SHARED_GROUNDING_RULES}`,
  },
  internal_memo: {
    anchorQueries: [
      "issue question presented",
      "background facts summary",
      "applicable law statute rule",
      "analysis discussion application",
      "conclusion recommendation",
    ],
    outline:
      "## Issue\n## Short Answer\n## Facts\n## Discussion\n## Conclusion\n## Sources",
    systemPrompt: `You are a senior associate drafting a FIRST-PASS INTERNAL MEMO for partner review.

Produce a memo with these sections (use exactly these headings):
## Issue
## Short Answer
## Facts
## Discussion
## Conclusion
## Sources

Keep the "Short Answer" to 1–3 sentences. The "Discussion" should be 2–4 short paragraphs.

${SHARED_GROUNDING_RULES}`,
  },
};

export function specFor(t: DraftType): DraftSpec {
  return SPECS[t];
}
