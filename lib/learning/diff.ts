/**
 * Structured diff between the model-generated draft and the operator-edited
 * final. We compute:
 *
 *  - segments: a word-level oriented diff (Added / Removed / Unchanged) for
 *    the UI's side-by-side highlight view.
 *  - addedSentences / removedSentences: sentence-level lists used by the
 *    pattern extractor — sentences are the right unit for prose patterns
 *    ("section X added", "this phrasing replaced that phrasing").
 *  - similarity: 1.0 - normalised edit distance over characters. A floor of
 *    0.99 means the operator made no meaningful change; we skip pattern
 *    extraction in that case to save tokens.
 *
 * The `diff` library produces grouped diff parts; we re-shape them into the
 * narrower `DiffSegment` form used by the rest of the system.
 */
import { diffWords, diffSentences } from "diff";
import { splitSentences } from "../util";
import type { DiffSegment, DiffSummary } from "../types";

export function computeDiff(original: string, edited: string): DiffSummary {
  const parts = diffWords(original ?? "", edited ?? "");
  const segments: DiffSegment[] = parts.map((p) => ({
    kind: p.added ? "added" : p.removed ? "removed" : "unchanged",
    text: p.value,
  }));

  const sentParts = diffSentences(original ?? "", edited ?? "");
  const addedSentences: string[] = [];
  const removedSentences: string[] = [];
  for (const p of sentParts) {
    const sents = splitSentences(p.value);
    if (p.added) addedSentences.push(...sents);
    else if (p.removed) removedSentences.push(...sents);
  }

  return {
    segments,
    addedSentences,
    removedSentences,
    similarity: similarityRatio(original ?? "", edited ?? ""),
  };
}

function similarityRatio(a: string, b: string): number {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length) || 1;
  const dist = lev(a, b, max);
  return 1 - dist / max;
}

// Levenshtein with early termination. We don't need true precision here —
// we use the result to decide if the edit is meaningful enough to mine.
function lev(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      rowMin = Math.min(rowMin, curr[j]);
    }
    if (rowMin > max) return max;
    [prev, curr] = [curr, prev];
  }
  return Math.min(prev[n], max);
}
