import { nanoid } from "nanoid";

export const newId = (prefix = "id") => `${prefix}_${nanoid(12)}`;

/**
 * Sentence splitter tuned for legal text: keeps abbreviations like "v.",
 * "No.", "Sec.", "Mr.", "Cl." intact so they don't trigger spurious splits.
 */
const SENT_END = /([.!?])(\s+|$)/g;
const ABBREV_TAIL =
  /\b(v|vs|no|sec|sect|art|cl|para|mr|mrs|ms|dr|hon|inc|ltd|llp|llc|co|corp|p|pp|fig|id|cf|ed|ch|app|ex|misc|ave|st|jr|sr)\.$/i;

export function splitSentences(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  let buf = "";
  let last = 0;
  for (const m of text.matchAll(SENT_END)) {
    const idx = m.index! + m[0].length;
    const piece = text.slice(last, idx);
    buf += piece;
    if (!ABBREV_TAIL.test(buf.trim())) {
      out.push(buf.trim());
      buf = "";
    }
    last = idx;
  }
  if (last < text.length) buf += text.slice(last);
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out.filter(Boolean);
}

/** Token estimate: ~4 chars per token. Good enough for budget guards. */
export const estTokens = (s: string) => Math.ceil(s.length / 4);

/** Cosine similarity for unit-norm vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** L2-normalize in place. */
export function l2normalize(a: Float32Array): Float32Array {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  const n = Math.sqrt(s) || 1;
  for (let i = 0; i < a.length; i++) a[i] /= n;
  return a;
}
