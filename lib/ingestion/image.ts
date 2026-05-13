/**
 * Image OCR.
 *
 * Two-tier strategy:
 *  1) Preferred: vision OCR via gpt-4o (when OPENAI_API_KEY is set and
 *     PEARSON_VISION_OCR != "0"). Handles handwriting, cursive, mixed
 *     printed-and-handwritten pages, low-contrast scans.
 *  2) Fallback: tesseract.js with sharp-based preprocessing. Good for clean
 *     printed text only. Used when no API key is set or the vision path fails.
 *
 * Preprocessing (sharp: grayscale + normalise + median filter) is applied for
 * BOTH paths — vision OCR is robust enough that this is optional, but it
 * slightly improves results on faxed/photocopied scans.
 *
 * tesseract.js downloads the English language data (~10 MB) on first
 * invocation when used; the worker caches afterwards.
 */
import fs from "node:fs/promises";
import sharp from "sharp";
import { createWorker, type Worker } from "tesseract.js";
import { log, logError } from "../log";
import { isVisionOcrAvailable, visionOcrImage } from "./vision_ocr";

export type OcrResult = {
  text: string;
  confidence: number;
  /** Which engine produced this result. */
  engine: "vision" | "tesseract";
};

let _workerPromise: Promise<Worker> | null = null;

async function getWorker(): Promise<Worker> {
  if (!_workerPromise) {
    _workerPromise = (async () => {
      const w = await createWorker("eng");
      return w;
    })();
  }
  return _workerPromise;
}

export async function terminateOcr() {
  if (_workerPromise) {
    const w = await _workerPromise;
    await w.terminate();
    _workerPromise = null;
  }
}

/**
 * Preprocess + JPEG-encode at quality 85. The grayscale + normalise pass
 * boosts both tesseract and vision OCR accuracy; the JPEG encoding cuts
 * payload size (vs. PNG) by ~10x, which matters when we're sending dozens
 * of PDF pages to the vision API.
 */
async function preprocess(filePath: string): Promise<Buffer> {
  return sharp(filePath)
    .grayscale()
    .normalise()
    .median(1)
    .jpeg({ quality: 85 })
    .toBuffer();
}

async function preprocessBuffer(buf: Buffer): Promise<Buffer> {
  return sharp(buf)
    .grayscale()
    .normalise()
    .median(1)
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** Run tesseract on a preprocessed buffer. */
async function tesseractRecognize(buf: Buffer): Promise<OcrResult> {
  const worker = await getWorker();
  const { data } = await worker.recognize(buf);
  return {
    text: data.text.trim(),
    confidence: data.confidence ?? 0,
    engine: "tesseract",
  };
}

/**
 * Extract text from an image file. Routes to vision OCR when available,
 * falls back to tesseract.js otherwise. Both paths share the same shape so
 * callers do not need to branch.
 */
export async function extractImage(filePath: string): Promise<OcrResult> {
  await fs.access(filePath);
  const preprocessed = await preprocess(filePath);

  if (isVisionOcrAvailable()) {
    try {
      const r = await visionOcrImage(preprocessed, { mimeType: "image/jpeg" });
      return { text: r.text, confidence: r.confidence, engine: "vision" };
    } catch (err) {
      logError("image-ocr", "vision OCR failed, falling back to tesseract", err);
    }
  } else {
    log("image-ocr", "vision OCR unavailable — using tesseract");
  }

  return tesseractRecognize(preprocessed);
}

/** Same as extractImage but takes a buffer (used by PDF rasteriser). */
export async function extractImageBuffer(
  buffer: Buffer,
  opts: { pageHint?: string; mimeType?: string } = {},
): Promise<OcrResult> {
  const preprocessed = await preprocessBuffer(buffer);

  if (isVisionOcrAvailable()) {
    try {
      const r = await visionOcrImage(preprocessed, {
        mimeType: opts.mimeType ?? "image/jpeg",
        pageHint: opts.pageHint,
      });
      return { text: r.text, confidence: r.confidence, engine: "vision" };
    } catch (err) {
      logError("image-ocr", "vision OCR failed, falling back to tesseract", err, {
        pageHint: opts.pageHint,
      });
    }
  }

  return tesseractRecognize(preprocessed);
}
