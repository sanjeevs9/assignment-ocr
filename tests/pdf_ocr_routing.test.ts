/**
 * Routing tests for the scanned-PDF OCR path.
 *
 * These verify the *decision* logic (which pages need OCR, when do we skip)
 * without actually running gpt-4o vision. We mock pdf-parse, the rasteriser,
 * and the image OCR layer so the test runs deterministically without API
 * keys or large PDF fixtures.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// pdf-parse mock — must support the pagerender callback our extractor uses.
vi.mock("pdf-parse", () => ({
  default: vi.fn(),
}));
vi.mock("pdf-to-png-converter", () => ({
  pdfToPng: vi.fn(),
}));
vi.mock("../lib/ingestion/image", () => ({
  extractImageBuffer: vi.fn(),
}));
vi.mock("../lib/ingestion/vision_ocr", () => ({
  isVisionOcrAvailable: vi.fn(),
  visionOcrImage: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({
  default: { readFile: vi.fn().mockResolvedValue(Buffer.from("fake-pdf-bytes")) },
}));

import pdfParse from "pdf-parse";
import { pdfToPng } from "pdf-to-png-converter";
import { extractImageBuffer } from "../lib/ingestion/image";
import { isVisionOcrAvailable } from "../lib/ingestion/vision_ocr";
import { extractPdf } from "../lib/ingestion/pdf";

const mockPdfParse = vi.mocked(pdfParse);
const mockPdfToPng = vi.mocked(pdfToPng);
const mockExtractImageBuffer = vi.mocked(extractImageBuffer);
const mockIsVisionOcrAvailable = vi.mocked(isVisionOcrAvailable);

/**
 * Helper: configure pdf-parse to behave like the real lib — invoke the
 * pagerender callback once per page, passing a stub pdfjs PageProxy.
 */
function setupPagerender(pages: string[]) {
  mockPdfParse.mockImplementation(async (_buf, opts) => {
    const o = opts as { pagerender?: (p: object) => Promise<string> } | undefined;
    if (o?.pagerender) {
      for (const text of pages) {
        await o.pagerender({
          getTextContent: async () => ({
            items: text.split(" ").map((w) => ({ str: w })),
          }),
        });
      }
    }
    return {
      text: pages.join("\n\n"),
      numpages: pages.length,
      info: {},
      metadata: null,
      version: "test",
    } as never;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PEARSON_PDF_OCR;
  delete process.env.PEARSON_PDF_OCR_MAX_PAGES;
});

afterEach(() => {
  delete process.env.PEARSON_PDF_OCR;
  delete process.env.PEARSON_PDF_OCR_MAX_PAGES;
});

describe("extractPdf — text-layer fast path", () => {
  it("returns text-layer output unchanged for born-digital PDFs", async () => {
    setupPagerender([
      "A".repeat(2000),
      "B".repeat(2000),
      "C".repeat(2000),
      "D".repeat(2000),
      "E".repeat(2000),
    ]);

    const r = await extractPdf("/tmp/x.pdf");

    expect(r.looksScanned).toBe(false);
    expect(r.ocrPages).toBe(0);
    expect(mockPdfToPng).not.toHaveBeenCalled();
    expect(r.text.length).toBeGreaterThan(0);
  });
});

describe("extractPdf — fully scanned PDF, no vision OCR", () => {
  it("falls back to a clear hint message when vision OCR is unavailable", async () => {
    setupPagerender(Array(10).fill("https://upscpdf.com"));
    mockIsVisionOcrAvailable.mockReturnValue(false);

    const r = await extractPdf("/tmp/x.pdf");

    expect(r.looksScanned).toBe(true);
    expect(r.ocrPages).toBe(0);
    expect(r.text).toContain("OPENAI_API_KEY");
    expect(mockPdfToPng).not.toHaveBeenCalled();
  });
});

describe("extractPdf — scanned PDF with vision OCR", () => {
  it("rasterises the scanned pages and merges OCR text into result", async () => {
    // Pages 1, 2, 4 are watermarks; page 3 has rich text-layer content.
    setupPagerender([
      "https://upscpdf.com Download From >> https://upscpdf.com",
      "https://upscpdf.com Download From >> https://upscpdf.com",
      "This page has rich text layer content with enough substance that it should not be re-OCRed because pdf-parse already captured it cleanly without any noise or watermark.",
      "https://upscpdf.com Download From >> https://upscpdf.com",
    ]);
    mockIsVisionOcrAvailable.mockReturnValue(true);

    mockPdfToPng.mockResolvedValue([
      { pageNumber: 1, content: Buffer.from("png-p1"), path: "", name: "" },
      { pageNumber: 2, content: Buffer.from("png-p2"), path: "", name: "" },
      { pageNumber: 4, content: Buffer.from("png-p4"), path: "", name: "" },
    ] as never);

    mockExtractImageBuffer.mockImplementation(async (_buf, opts) => ({
      text: `OCR text for ${opts?.pageHint}`,
      confidence: 92,
      engine: "vision" as const,
    }));

    const r = await extractPdf("/tmp/x.pdf");

    expect(mockPdfToPng).toHaveBeenCalledTimes(1);
    const args = mockPdfToPng.mock.calls[0][1] as { pagesToProcess: number[] };
    expect(args.pagesToProcess.sort()).toEqual([1, 2, 4]);
    expect(r.ocrPages).toBe(3);
    expect(r.text).toContain("OCR text for page 1/4");
    expect(r.text).toContain("OCR text for page 2/4");
    expect(r.text).toContain("OCR text for page 4/4");
    expect(r.text).toContain("This page has rich text layer content");
  });

  it("respects PEARSON_PDF_OCR=0 by skipping the rasterise/OCR pass", async () => {
    process.env.PEARSON_PDF_OCR = "0";
    setupPagerender(Array(10).fill("https://wm.com"));
    mockIsVisionOcrAvailable.mockReturnValue(true);

    const r = await extractPdf("/tmp/x.pdf");

    expect(r.ocrPages).toBe(0);
    expect(mockPdfToPng).not.toHaveBeenCalled();
  });

  it("caps OCR page count at PEARSON_PDF_OCR_MAX_PAGES", async () => {
    process.env.PEARSON_PDF_OCR_MAX_PAGES = "5";
    setupPagerender(Array(50).fill("https://wm.com"));
    mockIsVisionOcrAvailable.mockReturnValue(true);
    mockPdfToPng.mockResolvedValue(
      Array(5)
        .fill(0)
        .map((_, i) => ({
          pageNumber: i + 1,
          content: Buffer.from(`p${i + 1}`),
          path: "",
          name: "",
        })) as never,
    );
    mockExtractImageBuffer.mockResolvedValue({
      text: "ok",
      confidence: 90,
      engine: "vision",
    });

    const r = await extractPdf("/tmp/x.pdf");

    expect(r.ocrPages).toBe(5);
    const args = mockPdfToPng.mock.calls[0][1] as { pagesToProcess: number[] };
    expect(args.pagesToProcess).toHaveLength(5);
  });

  it("survives OCR errors on individual pages without throwing", async () => {
    setupPagerender([
      "https://wm.com Download From",
      "https://wm.com Download From",
    ]);
    mockIsVisionOcrAvailable.mockReturnValue(true);
    mockPdfToPng.mockResolvedValue([
      { pageNumber: 1, content: Buffer.from("p1"), path: "", name: "" },
      { pageNumber: 2, content: Buffer.from("p2"), path: "", name: "" },
    ] as never);
    mockExtractImageBuffer
      .mockResolvedValueOnce({ text: "ok page 1", confidence: 90, engine: "vision" })
      .mockRejectedValueOnce(new Error("API blew up"));

    const r = await extractPdf("/tmp/x.pdf");

    expect(r.ocrPages).toBe(1);
    expect(r.text).toContain("ok page 1");
  });

  it("flags every page when avg chars per page is below the scanned threshold", async () => {
    // 5 pages all under 150 chars → looksScanned=true → all 5 need OCR.
    setupPagerender([
      "Lecture 1 - introduction notes brief snippet only",
      "Lecture 2 - some short text",
      "Lecture 3 - even shorter",
      "Lecture 4 - tiny",
      "Lecture 5 - end",
    ]);
    mockIsVisionOcrAvailable.mockReturnValue(true);
    mockPdfToPng.mockResolvedValue(
      Array(5)
        .fill(0)
        .map((_, i) => ({
          pageNumber: i + 1,
          content: Buffer.from(`p${i + 1}`),
          path: "",
          name: "",
        })) as never,
    );
    mockExtractImageBuffer.mockImplementation(async (_b, opts) => ({
      text: `transcribed ${opts?.pageHint}`,
      confidence: 90,
      engine: "vision",
    }));

    const r = await extractPdf("/tmp/x.pdf");
    expect(r.looksScanned).toBe(true);
    expect(r.ocrPages).toBe(5);
  });
});
