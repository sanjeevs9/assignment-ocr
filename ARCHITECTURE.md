# Architecture

This document describes the design of the document-drafting workbench: how
the four stages (ingestion, retrieval, generation, learning) compose, the
data that flows between them, and the trade-offs taken at each step. For
the metric-side complement, see [`EVALUATION.md`](./EVALUATION.md).

The whole system runs in a single Next.js process. SQLite is the only
persistent store. No external services are required at runtime.

---

## 1. Data model

A single SQLite database under `data/pearson.sqlite` holds five tables.

```
documents      one row per uploaded file
  ├── id, filename, mime, size, uploaded_at
  ├── status: pending | processing | ready | error
  ├── extracted_text  (post-normalisation, full text)
  ├── page_count
  ├── structured     (JSON: parties, dates, money, case_numbers, …)
  ├── ocr_used        (true when vision/tesseract OCR contributed text)
  ├── ocr_confidence  (avg vision-OCR confidence across OCR'd pages, 0–100)
  └── error           (only on failure)

chunks         one row per retrievable passage
  ├── id, document_id, chunk_index
  ├── text
  ├── start_char, end_char           (offsets into extracted_text)
  ├── page                           (when known from the extractor)
  └── embedding BLOB                 (Float32Array, 384 dim, L2-normalised)

drafts         one row per generated draft (and any subsequent edit)
  ├── id, draft_type, instructions
  ├── document_ids   (JSON array — drafts can span multiple docs)
  ├── content        (model output)
  ├── evidence       (JSON: { "C1": chunk_id, "C2": chunk_id, … })
  ├── patterns_applied (JSON array of {id, rule, category})
  ├── created_at
  └── edited_content, edited_at      (post-edit final form)

patterns       one row per learned rule
  ├── id, category (style|structure|content|phrasing|citation)
  ├── rule         (imperative sentence)
  ├── scope        (draft_type or 'global')
  ├── examples     (JSON array of short excerpts that triggered observations)
  ├── observations (reinforcement count)
  ├── last_seen, created_at
  └── active

edit_events    audit trail of operator edits
  ├── id, draft_id
  ├── diff               (full DiffSummary as JSON)
  ├── patterns_extracted (records committed for this edit)
  └── created_at
```

All TypeScript types live in `lib/types.ts`; converters in `lib/db.ts`
shuttle between row shapes and the camelCase domain types.

---

## 2. Ingestion

`lib/ingestion/pipeline.ts:ingestDocument(input)` is the single entry
point. It writes the upload to `data/uploads/<docId>/<filename>`,
inserts a `documents` row in `processing` state, then dispatches:

| Detected as | Extractor | Notes |
|---|---|---|
| PDF (`application/pdf` / `.pdf`) | `extractPdf` | Two-pass: pdf-parse's `pagerender` callback first (per-page text-layer extraction). Pages that come back nearly empty or watermark-dominated are auto-rasterised via `pdf-to-png-converter` and routed through vision OCR. See §2.1. |
| Image (`image/*`, `.png/.jpg/.tiff/.webp`) | `extractImage` | `sharp` preprocessing (grayscale + normalise + median-blur, JPEG-85 encoding) then either vision OCR (preferred, handles handwriting) or tesseract.js (offline fallback). |
| DOCX | `extractDocx` (`mammoth`) | Returns raw text without inline formatting. |
| Plain text / unknown | `extractTextFile` | UTF-8 first, latin1 fallback for legacy encodings. |

Each extractor returns a `{ text, pageCount, ocrUsed, ocrConfidence }`
shape. The text is then passed through `lib/ingestion/normalize.ts`:

- rejoin hyphenated line breaks (`indem-\nnify` → `indemnify`)
- collapse internal whitespace, preserve paragraph breaks
- fix OCR digit confusions (`O`/`l` → `0`/`1`) **only when surrounded by
  digits** — keeping false-positive risk low on real prose
- strip control chars except `\n`/`\t`

### 2.1 Vision OCR for handwriting and scans

`lib/ingestion/vision_ocr.ts` runs a vision-capable model (`gpt-4o-mini`
by default; configurable via `PEARSON_VISION_MODEL`) over preprocessed
image buffers. A strict transcription system prompt instructs the model
to (a) output only the transcribed text, (b) preserve line breaks and
reading order, (c) mark uncertain regions as `[illegible]` rather than
guessing, and (d) tag diagrams inline as `[diagram: …]`. The model
handles cursive English, mixed printed-and-handwritten pages, faxed and
photocopied scans far better than Tesseract's LSTM.

For PDFs that contain scanned/handwritten pages, `extractPdf`:

1. Calls pdf-parse with a `pagerender` callback so per-page text is
   captured reliably (the default join-on-newlines loses page boundaries).
2. Flags each page as "needs OCR" if its trimmed text-layer length is
   < 30 chars, or > 70% URL/boilerplate, or the whole document
   averages < 150 chars/page.
3. Rasterises the flagged pages at the configured `viewportScale`
   (default 2.0×) using `pdf-to-png-converter` (MIT, prebuilt
   binaries — no native compilation step).
4. JPEG-encodes each rasterised page through the same `sharp` pipeline
   used for image uploads (cuts payload size ~3× vs PNG with no
   meaningful OCR quality loss).
5. Dispatches the OCR calls **in parallel** (configurable concurrency,
   default 6) using `Promise.allSettled` — a single page failure does
   not abort the rest.
6. Merges OCR text into the result on a per-page basis, preferring
   text-layer output when it was substantive and non-watermark.

Safety guards:

- `PEARSON_PDF_OCR_MAX_PAGES` caps how many pages we'll OCR per PDF
  (default 40) so a 200-page scan doesn't quietly run up the API bill.
- `PEARSON_PDF_OCR=0` disables the OCR pass entirely (text-layer only).
- `PEARSON_VISION_OCR=0` forces tesseract.js as fallback even when an
  API key is set — useful for CI determinism or offline runs.
- When no API key is set and the document is fully scanned, ingestion
  succeeds with a clear hint message rather than failing — downstream
  retrieval still works against whatever text-layer was recovered.

Then `lib/ingestion/structure.ts` extracts a `StructuredFields` object:

1. **Regex sweep** for dates (multiple international formats), monetary
   amounts (`USD`, `Rs.`, `€`, `£`, etc., with magnitude suffixes), case
   numbers, property identifiers, and `X v. Y` party patterns.
2. **LLM refinement**: the regex output is handed to OpenAI as a "hints"
   block alongside the first 8 KB of cleaned text. The model is told to
   (a) only return values supported by the text, (b) dedupe / normalise,
   (c) infer the `document_kind` and `jurisdiction` when obvious. The
   schema is enforced with Zod through the AI SDK's `generateObject`,
   which under the hood uses OpenAI's structured-outputs JSON-schema mode.

If no API key is set the LLM step is skipped and the regex output is
returned as-is — useful in CI and during dev. The downstream pipeline
treats `StructuredFields` as best-effort; nothing breaks if a field is
missing.

Finally the row is updated to `ready`, and `indexDocument` (retrieval)
chunks and embeds the text.

---

## 3. Retrieval

Three stages, all in-process.

### 3.1 Chunking — `lib/retrieval/chunker.ts`

Paragraph-aware: blank lines split paragraphs first (preserving recitals
and numbered clauses); paragraphs pack into ~1200-char chunks; oversize
paragraphs sentence-split. Each chunk carries `startChar` / `endChar`
offsets so the UI can show "this evidence came from chars 4218–5320 of
*notice_of_motion.txt*". Overlap of ~180 chars between adjacent chunks
guards against passages bisected by a chunk boundary.

### 3.2 Embeddings — `lib/retrieval/embeddings.ts`

`@xenova/transformers` runs `Xenova/all-MiniLM-L6-v2` in-process. The
pipeline is lazy-loaded on first call (~10 s cold-start; model is cached
under `node_modules/@xenova/transformers/.cache` for subsequent runs).
Embeddings are L2-normalised so cosine similarity collapses to a dot
product. Vectors are persisted as SQLite BLOBs (`Float32Array → Buffer`,
1.5 KB per chunk).

### 3.3 Hybrid retrieval — `lib/retrieval/retriever.ts`

For each query / document-id set:

1. Pull every chunk row for the documents (typically dozens).
2. Build an in-memory BM25 index over those chunks (`k1=1.5`, `b=0.75`,
   stopword-filtered tokenisation).
3. Embed the query, compute cosine against every chunk.
4. Take the two ranked lists and combine with **Reciprocal Rank Fusion**
   (`score = Σ 1 / (60 + rank_i + 1)`), no score normalisation needed.

The returned `ScoredChunk[]` carries both component scores so the UI's
evidence inspector can show *why* a chunk surfaced. RRF was chosen over
weighted-sum fusion specifically because it doesn't require calibrating
the relative weights of BM25 (unbounded) and cosine (`[0,1]`), and it
gracefully tolerates a single uninformative ranker.

---

## 4. Draft generation

`lib/generation/drafter.ts:generateDraft(input)` orchestrates:

1. **Anchor retrieval.** Each draft type defines 3–5 anchor queries
   (`lib/generation/prompts.ts:SPECS`). Plus the operator's free-text
   instructions if any. Fire each through the hybrid retriever, union
   results, dedupe by chunk id, keep top-N by best RRF score.

2. **Evidence packaging.** Number the chunks `[C1]`..`[Cn]`, build the
   `EvidenceMap` (`tag → chunkId`), and serialise as a single citation
   block in the user message.

3. **Pattern injection.** Pull the active pattern bundle for this draft
   type (next section), render it as numbered imperative rules grouped
   by category, and prepend it to the system prompt above the standing
   grounding scaffold.

4. **LLM call.** AI SDK → OpenAI (or the offline stub). Temperature
   `0.2`. The system prompt is strict on grounding:

   ```
   GROUNDING RULES — these are non-negotiable:
   1. Every factual assertion MUST be backed by an inline citation tag like
      [C3] that refers to a numbered evidence excerpt provided in the user
      message.
   2. Do NOT invent facts, parties, dates, dollar amounts, statute numbers,
      or property identifiers. If something is not in the evidence, write
      "not stated in documents" rather than guessing.
   3. If the evidence is ambiguous or conflicting, flag the conflict in a
      single bracketed note like "[CONFLICT: C2 says X; C5 says Y]".
   …
   End the draft with a "## Sources" section listing each [C#] used and the
   one-line excerpt it supports.
   ```

5. **Persistence + inspection.** The draft row stores the body, the
   evidence map, and the list of patterns that informed generation.
   `inspectCitations(draft)` walks the `[C#]` tags in the output, resolves
   them against the evidence map, and reports any **broken** tags (cited
   numbers we didn't supply) — surfaced in the UI and used in evaluation.

The draft types share the grounding rules but differ in retrieval anchors
and section scaffolding:

- `case_fact_summary` — Parties / Background Facts / Claims / Relief / Procedural Status
- `title_review` — Property / Owner / Chain of Title / Encumbrances / Easements / Open Issues
- `notice_summary` — Overview / Sender-Recipient / Demands & Deadlines / Legal Basis / Recommended Response
- `document_checklist` — Referenced / Confirmed Present / Missing / Recommendations (checkbox style)
- `internal_memo` — Issue / Short Answer / Facts / Discussion / Conclusion

---

## 5. The improvement loop

This is the core differentiator of the submission. It runs as a single
function: `lib/learning/loop.ts:submitOperatorEdit({ draftId, editedContent })`.

### 5.1 Diff — `lib/learning/diff.ts`

Word-level diff for the UI's side-by-side view, **sentence-level** diff
for pattern mining (sentences are the right granularity for prose
patterns), plus a Levenshtein-based similarity ratio with early
termination. If the ratio ≥ 0.995 we skip pattern extraction entirely —
the edit was cosmetic.

### 5.2 Mining — `lib/learning/patterns.ts:extractPatterns`

The diff is rendered into a compact prompt as two lists (`Removed:` /
`Added:`), capped at 30 sentences each. We do **not** ship the full
original-vs-edited text — that's expensive and forces the LLM to re-diff.

The mining prompt asks for up to 5 **reusable** patterns, categorised
across `style | structure | content | phrasing | citation`, each as an
imperative sentence aimed at future drafts. Typo and one-off fixes are
explicitly told to be discarded. Output is Zod-validated.

### 5.3 Reinforcement — `lib/learning/patterns.ts:commitPatterns`

For each mined pattern, we query existing rules of the same
`(scope, category)` and look for a near-duplicate by **Dice coefficient
on character bigrams** of the rule text (threshold ≥ 0.78). If found:

- bump `observations += 1`
- refresh `last_seen = now`
- merge new examples (deduped, capped at 5 per pattern)

Otherwise insert a new row with `observations = 1, active = 1`.

Dice on bigrams is deliberately *not* LLM-based: it's cheap,
deterministic, and good enough for the imperative-sentence shape of our
rules ("Refer to … as 'our client' …" vs "Use 'our client' instead of …"
both score ≥ 0.8). When the heuristic mis-fires and produces two
near-duplicates, the next edit usually converges them.

### 5.4 Injection — `lib/learning/memory.ts:renderActivePatterns`

For a new draft of type `T`:

1. Pull all `active = 1` patterns where `scope IN (T, 'global')`.
2. Compute `score = observations × 0.5^(daysSinceLastSeen / 14)`.
3. Take top 10. Group by category. Render as numbered imperative rules:

   ```
   ### PHRASING
   1. (from prior edits, ×2) Refer to the plaintiff as 'our client' …

   ### STRUCTURE
   2. (from prior edits, ×1) Insert a '## Key Risks' section …
   ```

4. Return the rendered block + an `AppliedPattern[]` so the draft row
   can record which rules informed it (audit trail).

The 14-day half-life is the only tunable parameter and is chosen so
recently-reinforced rules dominate but older rules don't vanish abruptly
— they decay out, and a single fresh observation pulls them back. This
gives the system "muscle memory" without locking in early mistakes.

---

## 6. Why each major choice

| Decision | Why |
|---|---|
| Next.js App Router | Single-process delivery of API + UI in TypeScript; matches the AI SDK story; no separate frontend/backend handshake. |
| SQLite via `better-sqlite3` | Zero-infrastructure persistence with strong durability. Perfectly adequate for tens-of-thousands of chunks per matter. |
| Local embeddings (`Xenova/all-MiniLM-L6-v2`) | No embeddings API tax; deterministic; cached weights run on any laptop. Trivial swap to a managed service if needed. |
| Hybrid BM25 + dense + RRF | BM25 catches exact phrasing the LLM is more likely to hallucinate (statute numbers, dollar amounts); dense catches paraphrases. RRF avoids score-calibration headaches. |
| Inline `[C#]` citations + an evidence map | The cheapest way to make grounding **inspectable** — every claim resolves back to a stored chunk with offsets. |
| Pattern store with Dice-based reinforcement | Deterministic, cheap, language-model-free for the hot path. The LLM only mines — it doesn't decide equivalence. |
| Vision-OCR for scans/handwriting (gpt-4o-mini) | Tesseract collapses on cursive and mixed-content pages; a vision LLM transcribes them cleanly and at predictable cost. Tesseract remains as the offline-fallback so the system still runs without an API key. |
| In-process PDF rasterisation via `pdf-to-png-converter` | MIT-licensed and ships precompiled binaries (no native build step). Lets us send scanned PDF pages straight through the vision OCR path without forcing the operator to pre-convert pages to images. |
| Offline LLM stub | Lets CI / reviewers exercise the full wiring without an API key. The stub deliberately echoes citations from the prompt so the grounding path is still exercised. |

---

## 7. What I'd build next

In rough priority order:

1. **Streaming drafts.** AI SDK supports streaming; switching `POST
   /api/drafts` to stream tokens to the client would be one screen of code.
2. **Per-claim grounding verification.** A cheap post-hoc pass that
   re-asks the LLM "Does evidence [C2] actually support the claim '<…>'?"
   for each cited sentence, raising a warning on no.
3. **Active-learning UI cues.** Surface the top-3 most-reinforced patterns
   on a "next-draft preview" before generation, so the operator can
   selectively suppress one ("don't apply the 'bold money' rule this time").
4. **Cluster-then-retrieve over multi-document matters.** For larger
   matters, group chunks by document semantics first, then sample within
   group, to avoid retrieval being dominated by one chatty document.
5. **Hand off pattern-store evolution to a small fine-tune.** Once the
   pattern store stabilises across many matters, the rules can train a
   small LoRA on top of the draft model, replacing prompt-injection with
   model-internal preference.
