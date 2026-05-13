/**
 * Local sentence-embedding via @xenova/transformers (HuggingFace
 * transformers.js). Runs all-MiniLM-L6-v2 in-process — no API key needed,
 * no outbound network after the model is cached.
 *
 * The model is lazy-loaded on first call; subsequent calls hit a cached
 * pipeline. Embeddings are L2-normalised so cosine similarity == dot product.
 *
 * Outputs are returned as Float32Array (length 384) which we persist as a
 * SQLite BLOB.
 */
import { config } from "../config";
import { l2normalize } from "../util";

type Pipeline = (
  text: string | string[],
  opts?: Record<string, unknown>,
) => Promise<unknown>;

let _pipePromise: Promise<Pipeline> | null = null;

async function getPipe(): Promise<Pipeline> {
  if (!_pipePromise) {
    _pipePromise = (async () => {
      const tx = await import("@xenova/transformers");
      // Quiet down the transformers progress logs during tests/runs.
      (tx.env as { allowLocalModels?: boolean }).allowLocalModels = false;
      const pipe = (await tx.pipeline(
        "feature-extraction",
        config.embedModel,
      )) as unknown as Pipeline;
      return pipe;
    })();
  }
  return _pipePromise;
}

export async function embed(texts: string[]): Promise<Float32Array[]> {
  if (texts.length === 0) return [];
  const pipe = await getPipe();
  const out = (await pipe(texts, {
    pooling: "mean",
    normalize: true,
  })) as { data: Float32Array; dims: number[] };
  const dim = out.dims[out.dims.length - 1];
  const flat = out.data;
  const result: Float32Array[] = [];
  for (let i = 0; i < texts.length; i++) {
    const v = flat.slice(i * dim, (i + 1) * dim);
    result.push(l2normalize(new Float32Array(v)));
  }
  return result;
}

export async function embedOne(text: string): Promise<Float32Array> {
  const [v] = await embed([text]);
  return v;
}

export const EMBED_DIM = 384;
