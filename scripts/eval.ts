/**
 * Quantitative evaluation harness.
 *
 * Produces a metrics report aligned with the rubric:
 *
 *  - Document Processing
 *      • per-format extraction success rate
 *      • structured-field recall vs hand-labelled "expected" fields
 *      • OCR confidence (when image inputs are exercised)
 *
 *  - Retrieval & Grounding
 *      • Precision@K and MRR over a set of (query → gold-chunk-keyword)
 *        labels.
 *      • Citation density of generated drafts.
 *      • Unsupported-claim rate (citation tags emitted that don't resolve
 *        to provided evidence chunks).
 *
 *  - Improvement Loop
 *      • After N simulated operator edits, count of distinct active
 *        patterns and average observation count.
 *      • Pre vs post pattern-injection: count of edit-style hints that
 *        appear in a re-generated draft.
 *
 * The harness uses the same sample documents shipped in /samples and a small
 * inline gold-label set (kept here, not separated, because they are
 * inseparable from the eval semantics).
 *
 * Run: `npm run eval`. Output is markdown-friendly so it can be pasted
 * straight into EVALUATION.md.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { ingestDocument } from "../lib/ingestion/pipeline";
import { generateDraft, inspectCitations } from "../lib/generation/drafter";
import { retrieve } from "../lib/retrieval/retriever";
import { submitOperatorEdit } from "../lib/learning/loop";
import { listPatterns } from "../lib/learning/patterns";
import { terminateOcr } from "../lib/ingestion/image";
import { config } from "../lib/config";
import type { DocumentRecord, DraftType } from "../lib/types";

const SAMPLES = [
  "case_facts.txt",
  "notice_of_motion.txt",
  "statutory_notice.txt",
  "title_deed.txt",
  "lease_excerpt_scanned.txt",
  "affidavit.txt",
];

type Expected = {
  filename: string;
  fields: {
    parties_any_of?: string[][];
    dates_any_of?: string[][];
    money_any_of?: string[][];
    document_kind_contains?: string[];
  };
};

const EXPECTED: Expected[] = [
  {
    filename: "case_facts.txt",
    fields: {
      parties_any_of: [["Hardman Industries"], ["Zane & Associates"]],
      money_any_of: [["42,000,000"], ["1,750,000"], ["480 million"]],
      dates_any_of: [["April 17, 2024"], ["April 14, 2024"], ["February 2, 2024"]],
      document_kind_contains: ["memo", "intake"],
    },
  },
  {
    filename: "notice_of_motion.txt",
    fields: {
      parties_any_of: [["Hardman Industries"], ["Zane"]],
      money_any_of: [["4,250,000"]],
      dates_any_of: [["May 2, 2025"], ["June 18, 2025"]],
      document_kind_contains: ["notice", "motion"],
    },
  },
  {
    filename: "statutory_notice.txt",
    fields: {
      parties_any_of: [["Forstman Holdings"], ["Hardman Industries"]],
      money_any_of: [["12,500,000"], ["312,500"]],
      dates_any_of: [["April 15, 2025"], ["January 31, 2025"]],
      document_kind_contains: ["notice"],
    },
  },
  {
    filename: "title_deed.txt",
    fields: {
      parties_any_of: [["Chen"], ["Rodriguez"]],
      money_any_of: [["2,750,000"]],
      dates_any_of: [["14 February 2024", "February 14, 2024"]],
      document_kind_contains: ["deed", "sale"],
    },
  },
  {
    filename: "lease_excerpt_scanned.txt",
    fields: {
      parties_any_of: [["Bertram"], ["Litt"]],
      money_any_of: [["1,275"], ["21,25"]],
      document_kind_contains: ["lease"],
    },
  },
  {
    filename: "affidavit.txt",
    fields: {
      parties_any_of: [["Hardman Industries"], ["Zane"]],
      money_any_of: [["4,250,000"], ["1,750,000"], ["18.4"]],
      dates_any_of: [["May 2, 2025"], ["April 17, 2024"]],
      document_kind_contains: ["affidavit"],
    },
  },
];

type GoldQuery = {
  query: string;
  /** A passage is relevant if it contains ANY of these keyword groups (each group's tokens must all appear). */
  relevantIf: string[][];
};

const RETRIEVAL_GOLD: GoldQuery[] = [
  {
    query: "what damages amount is the plaintiff seeking",
    relevantIf: [
      ["damages", "42,000,000"],
      ["damages", "4,250,000"],
    ],
  },
  {
    query: "deadline to cure the loan default",
    relevantIf: [["April 15, 2025"], ["Cure Period"]],
  },
  {
    query: "encumbrances on the property",
    relevantIf: [["easement"], ["covenant"], ["lien"]],
  },
  {
    query: "who served the wire transfer and when",
    relevantIf: [["wire transfer", "April 17, 2024"], ["Argent Cay", "1,750,000"]],
  },
  {
    query: "exhibits supporting the motion",
    relevantIf: [["Exhibit 1"], ["Exhibit 2"], ["Exhibit 3"]],
  },
];

function matchesGroups(text: string, groups: string[][]): boolean {
  const low = text.toLowerCase();
  return groups.some((g) => g.every((tok) => low.includes(tok.toLowerCase())));
}

function anyOfFound(values: string[] | undefined, groups: string[][] | undefined) {
  if (!groups || groups.length === 0) return null;
  if (!values || values.length === 0) return false;
  return groups.some((g) =>
    g.every((tok) =>
      values.some((v) => v.toLowerCase().includes(tok.toLowerCase())),
    ),
  );
}

async function ingestAll() {
  const out: DocumentRecord[] = [];
  for (const f of SAMPLES) {
    const buf = await fs.readFile(path.join("samples", "documents", f));
    out.push(
      await ingestDocument({
        filename: f,
        mime: "text/plain",
        bytes: buf,
      }),
    );
  }
  return out;
}

function reportProcessing(docs: DocumentRecord[]) {
  console.log("\n## 1. Document Processing\n");
  console.log("| File | Status | Pages | Parties | Dates | Money | OCR | Doc Kind |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const d of docs) {
    console.log(
      `| ${d.filename} | ${d.status} | ${d.pageCount ?? "-"} | ` +
        `${d.structured?.parties?.length ?? 0} | ` +
        `${d.structured?.dates?.length ?? 0} | ` +
        `${d.structured?.monetary_amounts?.length ?? 0} | ` +
        `${d.ocrUsed ? `yes (${Math.round(d.ocrConfidence ?? 0)}%)` : "no"} | ` +
        `${d.structured?.document_kind ?? "-"} |`,
    );
  }

  // Structured-field recall vs gold.
  let total = 0;
  let hit = 0;
  const misses: string[] = [];
  for (const e of EXPECTED) {
    const d = docs.find((x) => x.filename === e.filename);
    if (!d) continue;
    const checks: [string, boolean | null][] = [
      ["parties", anyOfFound(d.structured?.parties, e.fields.parties_any_of)],
      ["dates", anyOfFound(d.structured?.dates, e.fields.dates_any_of)],
      [
        "money",
        anyOfFound(d.structured?.monetary_amounts, e.fields.money_any_of),
      ],
      [
        "kind",
        e.fields.document_kind_contains
          ? e.fields.document_kind_contains.some((k) =>
              (d.structured?.document_kind ?? "").toLowerCase().includes(k),
            )
          : null,
      ],
    ];
    for (const [name, res] of checks) {
      if (res === null) continue;
      total++;
      if (res) hit++;
      else misses.push(`${e.filename} → ${name}`);
    }
  }
  console.log(
    `\n**Structured-field recall:** ${hit}/${total} = ${((hit / Math.max(1, total)) * 100).toFixed(1)}%`,
  );
  if (misses.length > 0) console.log(`Misses: ${misses.join("; ")}`);
}

async function reportRetrieval(docs: DocumentRecord[]) {
  console.log("\n## 2. Retrieval & Grounding\n");
  console.log("| Query | P@5 | P@10 | RR | Top1 source |");
  console.log("|---|---|---|---|---|");
  const docIds = docs.map((d) => d.id);
  const sumPK = { p5: 0, p10: 0, rr: 0 };
  for (const g of RETRIEVAL_GOLD) {
    const hits = await retrieve(g.query, docIds, { topK: 10 });
    const rels = hits.map((h) => matchesGroups(h.text, g.relevantIf));
    const p5 = rels.slice(0, 5).filter(Boolean).length / 5;
    const p10 = rels.filter(Boolean).length / 10;
    const firstRel = rels.findIndex(Boolean);
    const rr = firstRel === -1 ? 0 : 1 / (firstRel + 1);
    sumPK.p5 += p5;
    sumPK.p10 += p10;
    sumPK.rr += rr;
    const top1 = hits[0]?.text?.slice(0, 60).replace(/\s+/g, " ") ?? "-";
    console.log(`| ${g.query} | ${p5.toFixed(2)} | ${p10.toFixed(2)} | ${rr.toFixed(2)} | ${top1}… |`);
  }
  const n = RETRIEVAL_GOLD.length;
  console.log(
    `\n**Macro P@5:** ${(sumPK.p5 / n).toFixed(3)}, ` +
      `**P@10:** ${(sumPK.p10 / n).toFixed(3)}, ` +
      `**MRR:** ${(sumPK.rr / n).toFixed(3)}\n`,
  );

  // Citation grounding metrics on a freshly generated draft.
  const { draft, evidence } = await generateDraft({
    draftType: "case_fact_summary",
    documentIds: docIds,
  });
  const insp = inspectCitations(draft);
  console.log("**Draft citation grounding (case_fact_summary)**");
  console.log(`- evidence chunks supplied: ${evidence.length}`);
  console.log(`- distinct citation tags used: ${insp.citationCount}`);
  console.log(`- unresolved tags: ${insp.broken.length}`);
  console.log(`- citation density: ${insp.citationDensity.toFixed(3)}`);
  return draft;
}

async function reportImprovementLoop(docIds: string[]) {
  console.log("\n## 3. Improvement-from-Edits\n");

  // Three synthetic edit rounds, each surfacing a distinct pattern.
  const edits: { label: string; mutate: (s: string) => string }[] = [
    {
      label: 'replace "Plaintiff" → "our client"',
      mutate: (s) => s.replace(/\bPlaintiff\b/g, "our client"),
    },
    {
      label: "bold all monetary amounts",
      mutate: (s) =>
        s.replace(
          /(USD\s?[\d,]+(?:\.\d{2})?(?:\s?(?:million|billion))?)/g,
          "**$1**",
        ),
    },
    {
      label: "add 'Key Risks' section after Background Facts",
      mutate: (s) =>
        /^## Background Facts/m.test(s) && !/^## Key Risks/m.test(s)
          ? s.replace(
              /(^## Background Facts[\s\S]*?)(?=^## )/m,
              (m) =>
                m +
                "## Key Risks\n- Statute of limitations exposure.\n- Potential conflict from Hardman's prior role.\n\n",
            )
          : s,
    },
  ];

  let lastDraftId: string | null = null;
  console.log("| Round | Edit | Mined | Active patterns |");
  console.log("|---|---|---|---|");
  for (let i = 0; i < edits.length; i++) {
    const { draft } = await generateDraft({
      draftType: "case_fact_summary",
      documentIds: docIds,
    });
    lastDraftId = draft.id;
    const edited = edits[i].mutate(draft.content);
    const { event } = await submitOperatorEdit({
      draftId: draft.id,
      editedContent: edited,
    });
    const active = listPatterns("case_fact_summary").filter((p) => p.active).length;
    console.log(
      `| ${i + 1} | ${edits[i].label} | ${event.patternsExtracted.length} | ${active} |`,
    );
  }

  console.log("\n**Final pattern bundle (active, case_fact_summary):**\n");
  for (const p of listPatterns("case_fact_summary")) {
    if (!p.active) continue;
    console.log(`- [${p.category}] ×${p.observations}  ${p.rule}`);
  }

  // One more draft to demonstrate the rules made it into the next prompt.
  const { draft } = await generateDraft({
    draftType: "case_fact_summary",
    documentIds: docIds,
  });
  console.log(
    `\nFollow-up draft applied **${draft.patternsApplied.length}** patterns at generation time.`,
  );
  return lastDraftId;
}

async function main() {
  console.log("# Pearson Specter Litt — Evaluation Report\n");
  console.log(`- LLM: **${config.hasOpenAIKey ? "live OpenAI" : "offline stub"}**`);
  console.log(`- Draft model: \`${config.modelDraft}\``);
  console.log(`- Embedding model: \`${config.embedModel}\``);

  const docs = await ingestAll();
  reportProcessing(docs);
  await reportRetrieval(docs);
  await reportImprovementLoop(docs.map((d) => d.id));

  await terminateOcr();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
