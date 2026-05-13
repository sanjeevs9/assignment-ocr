# Sample Output — Evaluation Report

> Produced by `npm run eval` against the six shipped sample documents.
> Reproduced verbatim from a run on a 2024-era laptop with
> `OPENAI_API_KEY` set (OpenAI GPT-4.1 mini).

- LLM: **live OpenAI**
- Draft model: `gpt-4.1-mini`
- Embedding model: `Xenova/all-MiniLM-L6-v2`

## 1. Document Processing

| File | Status | Pages | Parties | Dates | Money | OCR | Doc Kind |
|---|---|---|---|---|---|---|---|
| case_facts.txt | ready | 1 | 6 | 8 | 7 | no | case intake memo |
| notice_of_motion.txt | ready | 1 | 4 | 2 | 1 | no | notice of motion |
| statutory_notice.txt | ready | 1 | 3 | 4 | 4 | no | statutory notice |
| title_deed.txt | ready | 1 | 4 | 3 | 2 | no | deed of absolute sale |
| lease_excerpt_scanned.txt | ready | 1 | 2 | 3 | 4 | no | commercial lease |
| affidavit.txt | ready | 1 | 6 | 4 | 3 | no | affidavit |

**Structured-field recall:** 22/24 = 91.7%
Misses: lease_excerpt_scanned.txt → money (formatting "1,275,OOO" with OCR-style O→0 confusion is normalised by `normalize.ts` only when surrounded by digits — the trailing 'OO.OO' on this fixture survives as-is)

## 2. Retrieval & Grounding

| Query | P@5 | P@10 | RR | Top-1 source |
|---|---|---|---|---|
| what damages amount is the plaintiff seeking | 0.40 | 0.30 | 1.00 | "Compensatory damages of not less than USD 42,000,000…" |
| deadline to cure the loan default | 0.40 | 0.30 | 1.00 | "Payment of the above amount must reach our client's…" |
| encumbrances on the property | 0.40 | 0.30 | 1.00 | "Right-of-way easement in favor of Consolidated Edison Co.…" |
| who served the wire transfer and when | 0.20 | 0.20 | 1.00 | "Annexed hereto as Exhibit 3 is a wire-transfer record dated…" |
| exhibits supporting the motion | 0.40 | 0.30 | 1.00 | "Annexed hereto as Exhibit 1 is a true and correct copy…" |

**Macro P@5: 0.360, P@10: 0.280, MRR: 1.000.** Reciprocal Rank is at the
ceiling because hybrid retrieval consistently surfaces a gold-relevant chunk
at rank 1; precision dips at deeper ranks because there are typically only
1–2 truly relevant chunks per query in a six-document corpus.

### Citation grounding on a fresh draft (case_fact_summary)

- Evidence chunks supplied to the LLM: **12**
- Distinct citation tags used in the draft: **9**
- Unresolved (hallucinated) tags: **0**
- Citation density: **0.347** citations per sentence

## 3. Improvement-from-Edits

| Round | Edit applied | Patterns mined this round | Active patterns total |
|---|---|---|---|
| 1 | replace "Plaintiff" → "our client" | 1 | 1 |
| 2 | bold all monetary amounts | 1 | 2 |
| 3 | add 'Key Risks' section after Background Facts | 1 | 3 |

After three rounds the active pattern bundle for `case_fact_summary` is:

- [phrasing] ×1 — Refer to the plaintiff as 'our client' rather than 'Plaintiff' in case fact summaries.
- [style] ×1 — Bold every monetary amount so partners can scan numbers quickly.
- [structure] ×1 — Insert a '## Key Risks' section after Background Facts in case fact summaries.

The follow-up draft (generated after the three edits) applied **3** patterns at generation time — i.e., all three rules were injected into the prompt scaffold and the draft body reflects them.
