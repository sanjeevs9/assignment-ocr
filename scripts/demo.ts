/**
 * End-to-end demo: ingest → retrieve → draft → edit → learn → re-draft.
 *
 * Prints a structured trace + summary metrics, so reviewers can see the
 * whole pipeline running and verify that:
 *  (a) drafts cite back to specific evidence chunks,
 *  (b) the operator edit produces real, reusable patterns, and
 *  (c) a follow-up draft picks up those patterns in its prompt scaffold.
 *
 * Run with `npm run demo`. Works without an OpenAI key — drafts and
 * pattern extraction degrade to the offline stub, but the wiring is
 * fully exercised.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { ingestDocument } from "../lib/ingestion/pipeline";
import {
  generateDraft,
  inspectCitations,
  loadDraft,
} from "../lib/generation/drafter";
import { submitOperatorEdit } from "../lib/learning/loop";
import { listPatterns } from "../lib/learning/patterns";
import { renderActivePatterns } from "../lib/learning/memory";
import { terminateOcr } from "../lib/ingestion/image";
import { config } from "../lib/config";
import type { DraftType } from "../lib/types";

const DOC_FILES = ["case_facts.txt", "affidavit.txt", "notice_of_motion.txt"];

function hr(label: string) {
  const bar = "─".repeat(Math.max(0, 70 - label.length - 1));
  console.log(`\n${label} ${bar}`);
}

function trimMid(s: string, n: number) {
  if (s.length <= n) return s;
  const half = Math.floor(n / 2);
  return s.slice(0, half) + " …[trimmed]… " + s.slice(-half);
}

async function ingestAll() {
  hr("01 — INGESTION");
  const ids: string[] = [];
  for (const f of DOC_FILES) {
    const full = path.join("samples", "documents", f);
    const bytes = await fs.readFile(full);
    const doc = await ingestDocument({
      filename: f,
      mime: "text/plain",
      bytes,
    });
    console.log(
      `  • ${f.padEnd(28)} id=${doc.id}  ` +
        `parties=${(doc.structured?.parties ?? []).length}  ` +
        `dates=${(doc.structured?.dates ?? []).length}  ` +
        `money=${(doc.structured?.monetary_amounts ?? []).length}`,
    );
    ids.push(doc.id);
  }
  return ids;
}

async function draftAndInspect(
  draftType: DraftType,
  documentIds: string[],
  label: string,
) {
  hr(label);
  const { draft, evidence } = await generateDraft({
    draftType,
    documentIds,
  });
  const fresh = loadDraft(draft.id)!;
  const inspect = inspectCitations(fresh);
  console.log(`  draft id           : ${fresh.id}`);
  console.log(`  evidence chunks    : ${evidence.length}`);
  console.log(`  citation count     : ${inspect.citationCount}`);
  console.log(`  unresolved tags    : ${inspect.broken.length}`);
  console.log(`  citation density   : ${inspect.citationDensity.toFixed(3)}`);
  console.log(`  patterns applied   : ${fresh.patternsApplied.length}`);
  console.log("\n  --- DRAFT BODY (preview) ---");
  console.log(trimMid(fresh.content, 1400));
  return fresh;
}

/**
 * The simulated operator edit installs three patterns we expect the system
 * to mine:
 *   1. (structure) Insert "## Key Risks" section after Background Facts.
 *   2. (phrasing) Replace "Plaintiff" with "our client" throughout.
 *   3. (style) Wrap every monetary value in **bold**.
 *
 * Reviewers should see these patterns appear in the patterns list after the
 * edit and observe a follow-up draft of the same type incorporating them.
 */
function simulateOperatorEdit(content: string): string {
  let edited = content;
  edited = edited.replace(/\bPlaintiff\b/g, "our client");
  edited = edited.replace(
    /(USD\s?[\d,]+(?:\.\d{2})?(?:\s?(?:million|billion))?)/g,
    "**$1**",
  );
  // Insert a "Key Risks" section after Background Facts if present.
  if (/^## Background Facts/m.test(edited) && !/^## Key Risks/m.test(edited)) {
    edited = edited.replace(
      /(^## Background Facts[\s\S]*?)(?=^## )/m,
      (m) =>
        m +
        "## Key Risks\n- Statute of limitations exposure for any claim accruing prior to 2 February 2022.\n- Potential conflict from Defendant Hardman's prior C-suite role at our client.\n- Discovery scope likely to provoke a protective-order motion from Zane.\n\n",
    );
  }
  return edited;
}

async function main() {
  console.log("Pearson Specter Litt — end-to-end demo");
  console.log(
    `LLM mode           : ${config.hasOpenAIKey ? "live OpenAI" : "offline stub (no API key)"}`,
  );
  console.log(`Draft model        : ${config.modelDraft}`);
  console.log(`Embedding model    : ${config.embedModel}`);

  const ids = await ingestAll();

  const draftA = await draftAndInspect(
    "case_fact_summary",
    ids,
    "02 — INITIAL DRAFT (case_fact_summary, no learned patterns yet)",
  );

  hr("03 — OPERATOR EDIT");
  const editedContent = simulateOperatorEdit(draftA.content);
  const { event, improvement } = await submitOperatorEdit({
    draftId: draftA.id,
    editedContent,
  });
  console.log(
    `  edit similarity  : ${(event.diff.similarity * 100).toFixed(1)}%`,
  );
  console.log(`  removed sentences: ${event.diff.removedSentences.length}`);
  console.log(`  added sentences  : ${event.diff.addedSentences.length}`);
  console.log(
    `  patterns mined   : ${event.patternsExtracted.length} (active total: ${improvement.appliedCount})`,
  );
  for (const p of event.patternsExtracted) {
    console.log(
      `    • [${p.category}] ${p.rule}  (×${p.observations})`,
    );
  }

  hr("04 — ACTIVE PATTERN BUNDLE FOR NEXT DRAFT");
  const { rendered } = renderActivePatterns("case_fact_summary");
  console.log(rendered || "(none)");

  await draftAndInspect(
    "case_fact_summary",
    ids,
    "05 — RE-DRAFT (same type, patterns now in scope)",
  );

  hr("06 — PATTERNS STORE SNAPSHOT");
  const all = listPatterns();
  for (const p of all) {
    console.log(
      `  ${p.active ? "●" : "○"} [${p.category.padEnd(9)}] ×${String(p.observations).padStart(2)} ${p.rule}`,
    );
  }

  await terminateOcr();
  console.log("\nDone.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
