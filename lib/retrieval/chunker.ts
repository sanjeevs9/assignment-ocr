/**
 * Paragraph-aware chunker.
 *
 * - Splits on blank lines first (paragraph boundaries — preserves structure
 *   from legal recitals / numbered clauses).
 * - Packs paragraphs into ~`targetChars` chunks. Single oversize paragraphs
 *   are sentence-split.
 * - Carries `overlapChars` of trailing context into the next chunk so a
 *   passage referenced across a boundary is still retrievable on either side.
 */
import { splitSentences } from "../util";

export type ChunkSpec = {
  text: string;
  startChar: number;
  endChar: number;
  page: number | null;
};

const DEFAULTS = {
  targetChars: 1200, // ~300 tokens
  maxChars: 1800,
  overlapChars: 180,
};

export function chunk(
  text: string,
  opts: Partial<typeof DEFAULTS> = {},
): ChunkSpec[] {
  const o = { ...DEFAULTS, ...opts };
  if (!text.trim()) return [];

  const out: ChunkSpec[] = [];
  let cursor = 0;
  const paras = splitParas(text);

  let acc = "";
  let accStart = paras[0]?.start ?? 0;

  const flush = (endChar: number) => {
    const t = acc.trim();
    if (!t) return;
    out.push({
      text: t,
      startChar: accStart,
      endChar,
      page: null,
    });
    // Bring trailing overlap as the seed of the next chunk.
    const tailStart = Math.max(0, t.length - o.overlapChars);
    const overlap = t.slice(tailStart);
    acc = overlap ? overlap + "\n" : "";
    accStart = endChar - acc.length;
  };

  for (const p of paras) {
    if (p.text.length > o.maxChars) {
      // Sentence-split oversized paragraph
      if (acc) flush(p.start);
      const sentences = splitSentences(p.text);
      let sub = "";
      let subStart = p.start;
      let off = p.start;
      for (const s of sentences) {
        if (sub.length + s.length + 1 > o.maxChars && sub) {
          out.push({
            text: sub.trim(),
            startChar: subStart,
            endChar: off,
            page: null,
          });
          const overlap = sub.slice(Math.max(0, sub.length - o.overlapChars));
          sub = overlap + (overlap ? " " : "") + s;
          subStart = off - overlap.length;
        } else {
          sub += (sub ? " " : "") + s;
        }
        off += s.length + 1;
      }
      if (sub.trim()) {
        out.push({
          text: sub.trim(),
          startChar: subStart,
          endChar: p.end,
          page: null,
        });
      }
      acc = "";
      accStart = p.end;
      cursor = p.end;
      continue;
    }

    if (acc.length + p.text.length + 2 > o.targetChars && acc) {
      flush(cursor);
    }
    if (!acc) accStart = p.start;
    acc += (acc ? "\n\n" : "") + p.text;
    cursor = p.end;
  }
  flush(cursor);
  return out;
}

function splitParas(
  text: string,
): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  const re = /([\s\S]+?)(?:\n{2,}|$)/g;
  let m: RegExpExecArray | null;
  let cursor = 0;
  while ((m = re.exec(text)) !== null) {
    const t = m[1].trim();
    const start = m.index;
    const end = m.index + m[1].length;
    if (t) out.push({ text: t, start, end });
    cursor = re.lastIndex;
    if (cursor >= text.length) break;
  }
  return out;
}
