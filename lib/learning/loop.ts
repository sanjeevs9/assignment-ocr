/**
 * The end-to-end improvement loop, exposed as a single function for the API
 * route and the demo/eval scripts to call:
 *
 *   submitOperatorEdit({ draftId, editedContent })
 *     → diff(original, edited)
 *     → extractPatterns(LLM)
 *     → commitPatterns(reinforce or insert)
 *     → persist the edit event + edited content on the draft row
 *
 * Returns the diff summary, the persisted patterns, and a small "improvement
 * preview" — the rendered rule bundle a subsequent draft of the same type
 * would now receive. This is what powers the UI's "the system learned …"
 * panel after a save.
 */
import { getDb } from "../db";
import { newId } from "../util";
import { log, timed } from "../log";
import type { EditEvent } from "../types";
import { loadDraft } from "../generation/drafter";
import { computeDiff } from "./diff";
import { extractPatterns, commitPatterns } from "./patterns";
import { renderActivePatterns } from "./memory";

export async function submitOperatorEdit(opts: {
  draftId: string;
  editedContent: string;
}): Promise<{
  event: EditEvent;
  improvement: {
    rendered: string;
    appliedCount: number;
  };
}> {
  log("learn", "start", { draftId: opts.draftId, editedChars: opts.editedContent.length });

  const draft = loadDraft(opts.draftId);
  if (!draft) throw new Error(`Draft not found: ${opts.draftId}`);

  const original = draft.editedContent ?? draft.content;
  const edited = opts.editedContent;
  const diff = computeDiff(original, edited);
  log("learn", "diff computed", {
    similarity: Number(diff.similarity.toFixed(3)),
    addedSentences: diff.addedSentences.length,
    removedSentences: diff.removedSentences.length,
  });

  // Mine patterns from the diff.
  const extracted = await timed(
    "learn",
    "extract patterns",
    () =>
      extractPatterns({
        original,
        edited,
        diff,
        draftType: draft.draftType,
      }),
    { draftType: draft.draftType },
  );
  log("learn", "patterns extracted", { count: extracted.length });

  // Commit / reinforce.
  const committed = commitPatterns(extracted, draft.draftType);
  log("learn", "patterns committed", { count: committed.length });

  // Persist the edit event + the edited draft text.
  const db = getDb();
  const now = Date.now();
  const eventId = newId("evt");
  db.prepare(
    `INSERT INTO edit_events (id, draft_id, diff, patterns_extracted, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    eventId,
    draft.id,
    JSON.stringify(diff),
    JSON.stringify(committed),
    now,
  );
  db.prepare(
    `UPDATE drafts SET edited_content = ?, edited_at = ? WHERE id = ?`,
  ).run(edited, now, draft.id);

  const preview = renderActivePatterns(draft.draftType);
  log("learn", "done", {
    eventId,
    appliedPreview: preview.applied.length,
  });
  return {
    event: {
      id: eventId,
      draftId: draft.id,
      diff,
      patternsExtracted: committed,
      createdAt: now,
    },
    improvement: {
      rendered: preview.rendered,
      appliedCount: preview.applied.length,
    },
  };
}
