/**
 * BM25 sparse retrieval, single-pass over a small in-memory corpus.
 *
 * We build the index lazily over the chunks of the currently-selected
 * documents (typical query scope is one matter / a handful of docs), so we
 * don't try to maintain a persistent inverted index. For our corpus sizes
 * (tens to low thousands of chunks per matter) this is plenty fast.
 *
 * Tokenisation: lowercase, strip punctuation, split on whitespace, drop
 * common English stopwords. Legal-specific stopwords like "hereinafter" are
 * kept — they may help disambiguate clause types.
 */
const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "but",
  "if",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "such",
  "any",
  "all",
  "no",
  "not",
  "so",
  "than",
  "then",
  "there",
  "their",
  "they",
  "them",
  "we",
  "you",
  "i",
  "he",
  "she",
  "his",
  "her",
  "our",
]);

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t && !STOPWORDS.has(t) && t.length > 1);
}

export type Bm25Doc = { id: string; text: string };

export class Bm25 {
  private k1 = 1.5;
  private b = 0.75;
  private avgdl = 0;
  private N = 0;
  private docTokens: Map<string, string[]> = new Map();
  private docLen: Map<string, number> = new Map();
  private df: Map<string, number> = new Map();

  constructor(docs: Bm25Doc[]) {
    this.N = docs.length;
    let total = 0;
    for (const d of docs) {
      const toks = tokenize(d.text);
      this.docTokens.set(d.id, toks);
      this.docLen.set(d.id, toks.length);
      total += toks.length;
      const seen = new Set<string>();
      for (const t of toks) {
        if (!seen.has(t)) {
          this.df.set(t, (this.df.get(t) ?? 0) + 1);
          seen.add(t);
        }
      }
    }
    this.avgdl = this.N > 0 ? total / this.N : 0;
  }

  search(query: string, topK = 12): { id: string; score: number }[] {
    const qToks = tokenize(query);
    if (qToks.length === 0 || this.N === 0) return [];

    const scores: { id: string; score: number }[] = [];
    for (const [id, toks] of this.docTokens) {
      const dl = this.docLen.get(id) ?? 0;
      let score = 0;
      const tf: Record<string, number> = {};
      for (const t of toks) tf[t] = (tf[t] ?? 0) + 1;
      for (const q of qToks) {
        const f = tf[q];
        if (!f) continue;
        const df = this.df.get(q) ?? 0;
        if (df === 0) continue;
        const idf = Math.log((this.N - df + 0.5) / (df + 0.5) + 1);
        const denom = f + this.k1 * (1 - this.b + (this.b * dl) / (this.avgdl || 1));
        score += idf * ((f * (this.k1 + 1)) / denom);
      }
      if (score > 0) scores.push({ id, score });
    }
    scores.sort((a, b) => b.score - a.score);
    return scores.slice(0, topK);
  }
}
