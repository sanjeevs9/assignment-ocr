import type { DiffSummary } from "../types";

/**
 * Compact diff renderer used in the pattern-extraction prompt. We don't pass
 * the full original + edited text — that's expensive and forces the LLM to
 * re-diff. Instead we hand it the changes already isolated.
 */
export function renderDiffForPrompt(
  diff: DiffSummary,
  opts: { maxSentences?: number } = {},
): string {
  const cap = opts.maxSentences ?? 25;
  const added = diff.addedSentences.slice(0, cap);
  const removed = diff.removedSentences.slice(0, cap);
  const more = (n: number, total: number) =>
    total > n ? `\n[+${total - n} more not shown]` : "";

  return [
    `Removed (what the operator took out / replaced):`,
    removed.length ? removed.map((s, i) => `R${i + 1}. ${s}`).join("\n") : "(none)",
    more(cap, diff.removedSentences.length),
    "",
    `Added (what the operator put in):`,
    added.length ? added.map((s, i) => `A${i + 1}. ${s}`).join("\n") : "(none)",
    more(cap, diff.addedSentences.length),
  ]
    .filter(Boolean)
    .join("\n");
}
