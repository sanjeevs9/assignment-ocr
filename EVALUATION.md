# Evaluation

This document describes **how** the system is evaluated, **what** metrics
are produced, and **why** they map to the rubric. A representative report
produced by `npm run eval` is in
[`samples/outputs/sample_evaluation_report.md`](./samples/outputs/sample_evaluation_report.md).

The harness lives in [`scripts/eval.ts`](./scripts/eval.ts). It is fully
reproducible from this repository (the gold labels are inline in the
script so they cannot drift from the eval semantics).

---

## Rubric mapping

| Rubric area | How it's evaluated here |
|---|---|
| **Document Processing (25)** | Per-file extraction status; per-format structured-field recall vs an inline gold set; OCR confidence reported when image inputs are used; normalisation tested via unit tests on real OCR-style artifacts. |
| **Retrieval & Grounding (25)** | Macro Precision@5 / @10 and Mean Reciprocal Rank against a 5-query gold set whose relevance criteria are keyword-group conjunctions over chunk text; citation count + unresolved-tag rate on generated drafts; citation density (≈ citations per sentence). |
| **Draft Quality (10)** | Inspected qualitatively from the demo and the shipped sample draft — section structure, citation behaviour, presence of the required `## Sources` appendix. The harness also surfaces "broken" citation tags as a hard hallucination signal. |
| **Improvement from Edits (25)** | Across three synthetic edit rounds, count of distinct patterns mined, reinforcement counts on repeat edits, and *whether the next draft applies them at generation time* (recorded in `patterns_applied` on each new draft row). |
| **Code Quality (10)** | Module boundaries documented in [`ARCHITECTURE.md`](./ARCHITECTURE.md); the four pillars (ingestion, retrieval, generation, learning) are isolated and individually unit-tested; LLM use is gated behind a single wrapper. |
| **Documentation (5)** | This file + README + ARCHITECTURE + inline file-level docstrings on every module of consequence. |

---

## Reproducing

```bash
# Optional — without it, drafts and pattern extraction fall back to an
# offline stub. The grounding wiring still produces real metrics; only
# the draft body and pattern phrasing become placeholders.
export OPENAI_API_KEY=sk-…

npm install
npm run eval > EVAL_TODAY.md
```

The report is markdown-formatted so it can be diffed across runs.

---

## What the metrics mean

### Document Processing

- **Extraction status** (`ready` / `error`) is the most basic signal —
  zero errors across the six sample files is the bar.
- **Structured-field recall** is computed against an inline gold set in
  `scripts/eval.ts:EXPECTED`. For each (document, field) pair we list one
  or more *keyword groups*; the field counts as recalled if **any** group
  matches (case-insensitively, all tokens of the group must appear in the
  extracted values for that field). This is intentionally lenient — we
  don't penalise the system for normalising "USD 4,250,000.00" to
  "USD 4,250,000" or "14 February 2024" to "February 14, 2024".
- **OCR confidence** is reported when an image or scanned PDF was
  processed. For the six shipped samples, the image sample
  (`memorandum_scanned.png`) is OCR'd via the vision path and reports
  an average per-page confidence (length + `[illegible]`-ratio based).
  The remaining text/PDF samples have no image content so OCR confidence
  reads `-`. The OCR routing logic (which pages need OCR, fallback
  behaviour, parallel dispatch) is locked in by the two routing test
  files described below.

### Retrieval & Grounding

- **Precision@K** is the fraction of the top-K retrieved chunks that
  match the query's relevance criteria. Per-query relevance is encoded
  as a list of keyword groups in `RETRIEVAL_GOLD`; a chunk is relevant
  if any group's tokens all appear in its text.
- **Mean Reciprocal Rank** is the average of `1 / rank_of_first_relevant`
  over the gold set — the right metric for "did we surface a relevant
  passage at all, and how high?".
- **Citation count / density / unresolved-tags** are computed on a
  freshly generated `case_fact_summary` draft via `inspectCitations`. A
  high unresolved-tag count is a direct hallucination signal — the LLM
  cited evidence we didn't supply. We expect zero.

### Improvement-from-Edits

This is the most important section in the rubric (25 / 100) and the
hardest to evaluate quantitatively. The harness drives three synthetic
edits in sequence (each picked to surface a distinct, *reusable*
pattern), and reports:

1. **Mined per round** — does the LLM-driven pattern miner actually
   extract a generalisable rule each time?
2. **Active patterns total** — does the pattern store accumulate them
   correctly (and not duplicate)?
3. **Applied at next draft time** — does the prompt builder pick up the
   accumulated rules and inject them when a fresh draft is generated?

A passing run has `mined == 1` for each round (one new pattern per
distinct edit), `active total == 3` after three rounds, and `applied
== 3` on the follow-up draft. A subsequent run that *repeats* one of
the edits should bump that pattern's `observations` to 2 (rather than
inserting a duplicate) — covered by `tests/patterns.test.ts`.

---

## Limitations of this evaluation

- **Synthetic gold labels.** The relevance criteria for retrieval queries
  and the structured-field expectations are written by the same person
  who wrote the samples. A blind external rater would be stronger.
- **No human edit corpus.** Operator edits are simulated via deterministic
  string mutations. This guarantees pattern reproducibility for the
  harness but doesn't tell us how well the miner generalises to
  free-form partner edits — which is, of course, what the production
  evaluation should measure.
- **No A/B comparison of generations.** With more time I would set up a
  pairwise eval ("which draft does the partner prefer — the one with
  learned patterns applied, or the one without?") and run it on a
  held-out set of matters.
- **OCR accuracy isn't directly scored against a gold transcription.**
  We track per-page confidence (length-and-illegible-ratio proxy from
  the vision model) and the routing decisions are unit-tested, but
  word-error-rate against a hand-transcribed gold set is out of scope
  for the take-home. The vision OCR path has been validated end-to-end
  on a real 193-page handwritten study PDF — see the README's
  Troubleshooting section for cost / time guidance.

---

## What the unit tests cover

| File | What it locks in |
|---|---|
| `tests/chunker.test.ts` | Empty inputs, packing into target sizes, sentence-splitting oversize paragraphs, overlap between adjacent chunks. |
| `tests/bm25.test.ts` | Score ordering, stopword filtering, empty corpus/query handling, IDF behaviour. |
| `tests/diff.test.ts` | Identical-text similarity 1.0, added/removed sentence capture, empty-side cases. |
| `tests/patterns.test.ts` | New-pattern insertion, Dice-based reinforcement on near-duplicates, scope isolation across draft types, `renderActivePatterns` formatting and category grouping. |
| `tests/normalize.test.ts` | Hyphen-rejoin, conservative OCR digit cleanup, whitespace collapse with paragraph preservation. |
| `tests/structure.test.ts` | Multi-currency money, mixed-format dates, case numbers, property refs, party extraction via "X v. Y". |
| `tests/citations.test.ts` | Citation resolution, broken-tag detection, density computation. |
| `tests/image_ocr_routing.test.ts` | Vision-OCR-preferred routing when API key is set; fallback to tesseract when vision throws or is opt-out; pageHint plumbing for PDF-rasterised pages. |
| `tests/pdf_ocr_routing.test.ts` | Text-layer fast path for born-digital PDFs; full-scan + no-API-key hint behaviour; watermark detection; `PEARSON_PDF_OCR_MAX_PAGES` cap; per-page OCR failure isolation; "looks scanned" fallback when avg chars/page is below threshold. |

The tests deliberately do not require an LLM — they exercise the
deterministic surface area only. The LLM-dependent paths (structured-field
LLM refinement, pattern mining) are exercised end-to-end by
`scripts/demo.ts` and `scripts/eval.ts`.
