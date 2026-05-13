# Pearson Specter Litt — Document Drafting Workbench

A take-home submission for the AI Engineer role at **Pearson Specter Litt**.

The system ingests messy legal-style documents, extracts both clean text and
structured fields, retrieves grounded evidence per drafting task, generates
citation-anchored draft outputs, and **improves over time by learning from
how operators edit those drafts**.

Stack: **Next.js 15 (App Router) · TypeScript · AI SDK (OpenAI) ·
@xenova/transformers (local embeddings) · gpt-4o-mini vision +
tesseract.js (two-tier OCR) · pdf-to-png-converter (in-process PDF
rasterisation) · better-sqlite3**. Runs locally with `npm run dev`;
storage and embeddings stay on-machine. An OpenAI API key unlocks the
vision OCR path (handwriting, scanned PDFs) and live draft generation;
without one, the system degrades to a deterministic offline stub plus
tesseract.js, so the full pipeline is still exercisable in CI / on
reviewer machines with no key.

---

## Quick start

```bash
# Node 20+ is required (Node 24 LTS is the recommended version)
node --version

# Install deps
npm install

# (Optional but recommended) set your OpenAI key
cp .env.example .env
# … edit .env and set OPENAI_API_KEY=sk-…

# Seed the local SQLite store with the shipped sample documents
npm run seed

# Run the end-to-end demo (ingest → draft → edit → learn → re-draft)
npm run demo

# Open the operator workbench
npm run dev
# → http://localhost:3000

# Run the quantitative evaluation harness
npm run eval

# Run unit tests
npm test
```

Everything writes to `./data/` (SQLite + uploaded files). Delete that
directory to start fresh.

### What the workbench gives you

A three-pane UI:

- **Left** — Document library: upload, see status / structured fields /
  OCR confidence, click to select for drafting.
- **Centre** — Draft generation: pick draft type (case fact summary, title
  review, notice summary, document checklist, internal memo), optionally
  add free-text instructions, click *Generate*. The rendered draft has
  clickable `[C#]` tags that jump to the evidence panel. Click *Edit* to
  rewrite; *Save Edit & Learn* runs the improvement loop.
- **Right** — Evidence (chunks that supported each `[C#]`, with source
  filename and char offsets) **and** Learned Patterns (rules mined from
  prior edits, grouped by category, with observation counts).

---

## Architecture at a glance

```
┌─────────────┐   ┌───────────────┐   ┌─────────────┐   ┌────────────┐
│  Ingestion  │ → │   Retrieval   │ → │ Generation  │ → │  Learning  │
│  (per file) │   │  (per query)  │   │  (per task) │   │ (per edit) │
└─────────────┘   └───────────────┘   └─────────────┘   └────────────┘
       │                  │                    │              │
   PDF/DOCX/TXT      chunk + embed       AI SDK · OpenAI       diff
   image OCR        BM25 + dense                                ↓
   structuring     RRF hybrid             grounded prompt    LLM-mined
        ↓                ↓                with [C#] tags      patterns
        └────── SQLite ──┴────────────────────┴───────── reinforce
```

The detailed design — chunking strategy, hybrid retrieval scoring,
grounding rules, pattern-store schema, and reinforcement logic — is in
[`ARCHITECTURE.md`](./ARCHITECTURE.md). Quantitative evaluation methodology
and a sample report are in [`EVALUATION.md`](./EVALUATION.md).

---

## The improvement loop in one paragraph

When the operator saves an edit, the system computes a sentence-level diff
between the model-generated draft and the final version, hands the
*changes only* to an LLM with a strict pattern-mining prompt
(categorise → `style | structure | content | phrasing | citation`, surface
only reusable rules, skip typo fixes), and writes the result to a
SQLite-backed pattern store. Each new pattern is first compared against
existing rules of the same scope/category via Dice coefficient on token
bigrams — if it matches an existing rule at ≥ 0.78, we **reinforce** that
rule (bump observations, refresh `last_seen`, append the new example)
instead of inserting a duplicate. The next time a draft of the same type
is generated, the prompt builder pulls the top-K active patterns ranked by
`observations × recency_decay` (14-day half-life) and injects them as
numbered imperative rules above the standing grounding scaffold. Patterns
that stop being reinforced gracefully fall out of the prompt without being
deleted; operators can also manually deactivate a rule from the UI.

---

## API surface

All routes are JSON unless noted. Errors come back as
`{ "error": string, "issues"?: ZodIssue[] }` with appropriate HTTP codes.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/documents` | Upload one or more files (multipart `file` field). Returns ingested `DocumentRecord`s. |
| `GET`  | `/api/documents` | List all documents. |
| `GET`  | `/api/documents/:id` | Single document with its chunks. |
| `DELETE` | `/api/documents/:id` | Remove document + chunks. |
| `POST` | `/api/drafts` | `{ draftType, documentIds, instructions? }`. Returns `{ draft, evidence }`. |
| `GET`  | `/api/drafts` | List drafts (filter via `?documentId=…`). |
| `GET`  | `/api/drafts/:id` | Draft + resolved evidence + citation inspection. |
| `POST` | `/api/drafts/:id/edit` | `{ editedContent }`. Diffs, mines patterns, returns the event + updated active-rule preview. |
| `GET`  | `/api/patterns?scope=…` | List learned patterns, optionally scoped to a draft type or `global`. |
| `PATCH` | `/api/patterns` | `{ id, active }`. Manual activate/deactivate. |

Sample `curl` flow:

```bash
# Upload
curl -s -F file=@samples/documents/case_facts.txt \
     http://localhost:3000/api/documents | jq

# Generate a draft (paste the doc id from the previous response)
curl -s -X POST http://localhost:3000/api/drafts \
  -H 'content-type: application/json' \
  -d '{ "draftType": "case_fact_summary", "documentIds": ["doc_…"] }' | jq

# Submit an edit
curl -s -X POST http://localhost:3000/api/drafts/dft_xxx/edit \
  -H 'content-type: application/json' \
  -d '{ "editedContent": "…edited markdown…" }' | jq
```

---

## Project layout

```
.
├── app/                       Next.js App Router
│   ├── layout.tsx             root layout
│   ├── page.tsx               page shell → <Workbench/>
│   ├── workbench.tsx          single-file three-pane operator UI
│   ├── globals.css            minimal hand-rolled styles (no UI framework)
│   └── api/
│       ├── documents/         upload, list, delete, single
│       ├── drafts/            generate, list, single, edit
│       └── patterns/          list + activate/deactivate
├── lib/                       business logic — independent of Next.js
│   ├── config.ts              env-driven config (model names, paths, key gate)
│   ├── types.ts               shared TypeScript types
│   ├── db.ts                  SQLite schema + connection
│   ├── llm.ts                 AI-SDK wrapper with offline stub fallback
│   ├── util.ts                ids, sentence splitter, cosine, L2 normalise
│   ├── ingestion/             PDF / image / docx / txt + normalise + structure
│   ├── retrieval/             chunk + embed + BM25 + RRF retriever
│   ├── generation/            prompts, drafter, citation inspector
│   └── learning/              diff, pattern store, memory, end-to-end loop
├── samples/
│   ├── documents/             six legal-style sample inputs
│   └── outputs/               sample drafts, edits, eval reports
├── scripts/
│   ├── seed.ts                bulk-ingest samples (+ synthetic OCR PNG)
│   ├── demo.ts                end-to-end pipeline demo
│   └── eval.ts                rubric-aligned quantitative report
├── tests/                     Vitest unit tests (no LLM dependency)
├── package.json
├── tsconfig.json
├── next.config.ts
├── vitest.config.ts
├── Dockerfile
├── ARCHITECTURE.md            design + trade-offs
├── EVALUATION.md              metrics, methodology, sample report
└── README.md                  this file
```

---

## Limitations and trade-offs

- **OCR is two-tier and handles handwriting.**
  Born-digital PDFs go through `pdf-parse` (cheap, no network). Scanned and
  handwritten content goes through **vision OCR** via gpt-4o-mini using the
  AI SDK — this reliably transcribes cursive, mixed printed/handwritten
  pages, and low-contrast scans where tesseract.js would fail. For scanned
  PDFs we rasterise pages in-process via `pdf-to-png-converter` (MIT, ships
  prebuilt binaries — no native compilation step) and route each page
  through the vision OCR path. Tesseract.js remains as the offline fallback
  when no API key is available. Per-PDF OCR work is capped via
  `PEARSON_PDF_OCR_MAX_PAGES` (default 40) so a 200-page scan doesn't blow
  the API budget by surprise.
- **Embedding model is local.** `all-MiniLM-L6-v2` (384-dim) is downloaded
  on first use (~80 MB) and cached. It's deliberately compact — quality
  is sufficient for our corpus sizes and avoids an embeddings API call.
  Swap by setting `PEARSON_EMBED_MODEL`.
- **Vector store is SQLite + in-memory cosine.** For tens of thousands of
  chunks per matter that's fine. A drop-in upgrade path to pgvector / a
  managed vector DB is straightforward — the retriever only depends on
  `getDb()` and a chunk row shape.
- **Pattern matching uses bigram Dice similarity, not LLM-judged equivalence.**
  Cheap, deterministic, no extra tokens per edit. False-negative matches
  produce two patterns with the same intent — the next edit usually merges
  them once we've accumulated enough examples. An LLM-judged dedup pass
  would tighten this; it didn't justify the cost for the take-home scope.
- **Offline LLM mode is a stub.** When `OPENAI_API_KEY` is unset, both
  drafting and pattern extraction degrade to deterministic placeholders so
  the surrounding wiring is still demonstrable. Real drafts require a key.
- **OCR confidence is per-document, not per-region.** tesseract.js exposes
  word-level confidence too — we keep just the page-level average to keep
  the UI compact, but the data is one line change away.

---

## Troubleshooting

- `Error: better-sqlite3 was compiled against a different Node version`
  → `npm rebuild better-sqlite3`.
- First call to `embed()` takes ~10 s while the MiniLM model downloads. It
  cached after that. Set `PEARSON_EMBED_MODEL=…` to use a different model.
- First call to tesseract OCR takes ~5 s while tesseract.js loads English
  language data (only used as fallback now — see Vision OCR section).
- Drafts look like placeholders that say "offline stub" — set `OPENAI_API_KEY`.
- A 200-page scanned PDF takes 5+ minutes to OCR end-to-end. Cap the work
  with `PEARSON_PDF_OCR_MAX_PAGES`. Pages are rasterised at scale 2.0
  (~150 dpi) by default; bump `PEARSON_PDF_OCR_SCALE` for very small handwriting.
- Vision OCR using `gpt-4o-mini` costs roughly $0.001–$0.002 per page at
  default scale; switch to `gpt-4o` (set `PEARSON_VISION_MODEL`) for harder
  handwriting at higher cost.

---

## License

MIT for the implementation. Sample documents are fictional and reuse
names from the *Suits* television series; any resemblance to real legal
matters is coincidental.
