/**
 * Vision-based OCR for handwritten + scanned content.
 *
 * Uses the AI SDK + OpenAI's gpt-4o family (vision-capable). Drastically
 * outperforms Tesseract on handwriting and degraded scans because the model
 * has been trained on a huge corpus of handwritten + printed text.
 *
 * Flow:
 *  - Caller hands us an image buffer + mime type.
 *  - We dispatch a single multimodal message asking the model to *transcribe*
 *    (not summarise). The system prompt is strict about literal transcription
 *    so we can preserve structure for downstream chunking.
 *  - We return the extracted text plus a coarse confidence proxy (length-based).
 *
 * Falls back gracefully when OPENAI_API_KEY is unset — callers should check
 * `isVisionOcrAvailable()` and route to tesseract.js when this returns false.
 */
import { openai } from "@ai-sdk/openai";
import { generateText } from "ai";
import { config } from "../config";
import { log } from "../log";

export type VisionOcrResult = {
  text: string;
  confidence: number;
  model: string;
};

const VISION_SYSTEM = `
You are a precise OCR engine. Your job is to transcribe every legible character on the page — both handwritten AND printed — exactly as it appears.

Rules:
- Output ONLY the transcribed text. No commentary, no preamble, no "Here is the text:".
- Preserve line breaks, indentation, and the relative reading order.
- For numbered or bulleted lists, keep the markers (1., 2., -, *, etc.).
- For headings/titles that are visibly emphasised (boxed, underlined, ALL CAPS in the original), keep them on their own line.
- Where text is illegible or you are uncertain, write [illegible] (do NOT guess).
- Where the page contains diagrams or sketches, write [diagram: short description] on its own line.
- If a watermark or page-footer URL appears, you may omit it.
- Preserve cursive handwriting verbatim. Do not "correct" spelling or grammar.
`.trim();

export function visionOcrModel(): string {
  return process.env.PEARSON_VISION_MODEL ?? "gpt-4o-mini";
}

export function isVisionOcrAvailable(): boolean {
  // Opt-out via PEARSON_VISION_OCR=0; otherwise auto-enable when API key is set.
  if (process.env.PEARSON_VISION_OCR === "0") return false;
  return config.hasOpenAIKey;
}

/**
 * Run vision OCR on a single image buffer. Caller is responsible for ensuring
 * the buffer is a format gpt-4o accepts (PNG / JPEG / WebP / non-animated GIF).
 */
export async function visionOcrImage(
  buffer: Buffer,
  opts: { mimeType?: string; pageHint?: string } = {},
): Promise<VisionOcrResult> {
  const model = visionOcrModel();
  const t0 = Date.now();
  log("vision-ocr", "call", {
    model,
    bytes: buffer.length,
    pageHint: opts.pageHint,
  });

  const { text } = await generateText({
    model: openai(model),
    system: VISION_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: opts.pageHint
              ? `Transcribe this page (${opts.pageHint}) literally per the system rules.`
              : "Transcribe this page literally per the system rules.",
          },
          {
            type: "image",
            image: buffer,
            mimeType: opts.mimeType,
          },
        ],
      },
    ],
    temperature: 0,
    maxTokens: 4000,
  });

  const trimmed = text.trim();
  // Coarse confidence proxy: penalise very short outputs (likely refusal /
  // blank pages) and outputs dominated by [illegible] markers.
  const illegibleHits = (trimmed.match(/\[illegible\]/gi) ?? []).length;
  const tokens = trimmed.split(/\s+/).filter(Boolean).length;
  const illegibleRatio = tokens > 0 ? illegibleHits / tokens : 1;
  const lengthScore = Math.min(1, trimmed.length / 200);
  const confidence = Math.max(0, Math.min(100, (lengthScore - illegibleRatio) * 100));

  log("vision-ocr", "done", {
    model,
    ms: Date.now() - t0,
    chars: trimmed.length,
    illegible: illegibleHits,
    confidence: Number(confidence.toFixed(1)),
  });

  return { text: trimmed, confidence, model };
}
