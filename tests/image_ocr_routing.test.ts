/**
 * Routing tests for the image OCR path.
 *
 * Confirms the extractor prefers vision OCR when available, falls back to
 * tesseract.js otherwise, and reports the engine used.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("sharp", () => ({
  default: () => ({
    grayscale: () => ({
      normalise: () => ({
        median: () => ({
          jpeg: () => ({
            toBuffer: () => Promise.resolve(Buffer.from("preprocessed")),
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("tesseract.js", () => ({
  createWorker: vi.fn(async () => ({
    recognize: vi.fn(async () => ({
      data: { text: "tesseract output", confidence: 70 },
    })),
    terminate: vi.fn(),
  })),
}));
vi.mock("../lib/ingestion/vision_ocr", () => ({
  isVisionOcrAvailable: vi.fn(),
  visionOcrImage: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({
  default: { access: vi.fn().mockResolvedValue(undefined) },
}));

import {
  isVisionOcrAvailable,
  visionOcrImage,
} from "../lib/ingestion/vision_ocr";
import { extractImage, extractImageBuffer } from "../lib/ingestion/image";

const mockIsVisionAvailable = vi.mocked(isVisionOcrAvailable);
const mockVisionOcr = vi.mocked(visionOcrImage);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("extractImage — vision available", () => {
  it("uses vision OCR when isVisionOcrAvailable() returns true", async () => {
    mockIsVisionAvailable.mockReturnValue(true);
    mockVisionOcr.mockResolvedValue({
      text: "Handwritten notes recovered",
      confidence: 88,
      model: "gpt-4o-mini",
    });

    const r = await extractImage("/tmp/x.png");

    expect(r.engine).toBe("vision");
    expect(r.text).toBe("Handwritten notes recovered");
    expect(r.confidence).toBe(88);
    expect(mockVisionOcr).toHaveBeenCalledOnce();
  });

  it("falls back to tesseract if vision OCR throws", async () => {
    mockIsVisionAvailable.mockReturnValue(true);
    mockVisionOcr.mockRejectedValueOnce(new Error("rate limited"));

    const r = await extractImage("/tmp/x.png");

    expect(r.engine).toBe("tesseract");
    expect(r.text).toBe("tesseract output");
  });
});

describe("extractImage — vision unavailable", () => {
  it("uses tesseract when no API key / opted out", async () => {
    mockIsVisionAvailable.mockReturnValue(false);

    const r = await extractImage("/tmp/x.png");

    expect(r.engine).toBe("tesseract");
    expect(r.text).toBe("tesseract output");
    expect(mockVisionOcr).not.toHaveBeenCalled();
  });
});

describe("extractImageBuffer", () => {
  it("threads pageHint through to vision OCR for PDF-rasterised pages", async () => {
    mockIsVisionAvailable.mockReturnValue(true);
    mockVisionOcr.mockResolvedValue({
      text: "page text",
      confidence: 95,
      model: "gpt-4o-mini",
    });

    await extractImageBuffer(Buffer.from("png-bytes"), {
      pageHint: "page 7/100",
    });

    expect(mockVisionOcr).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({ pageHint: "page 7/100" }),
    );
  });
});
