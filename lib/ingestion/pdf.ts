/**
 * PDF extraction with automatic scanned-page handling.
 *
 * Strategy:
 *  1) Run pdf-parse for the cheap text-layer pass. Most born-digital PDFs
 *     (Word/LaTeX exports, e-filings) are done after this step.
 *  2) Detect pages with negligible text-layer yield. These are scans —
 *     handwritten notes, photographs of paper, low-quality faxes.
 *  3) For each scanned page, rasterise it to PNG (pdf-to-png-converter, which
 *     wraps pdfjs + a precompiled canvas binary) and run vision OCR on the
 *     image. The vision OCR module (gpt-4o family) handles handwriting and
 *     mixed printed/handwritten pages reliably.
 *  4) Merge born-digital and OCR'd page text in original page order.
 *
 * Watermark filtering: many PDF mills (UPSC notes, sample-document sites)
 * inject a per-page URL watermark via the text layer. We post-filter pages
 * whose text is dominated by a single repeated short string (URL pattern).
 *
 * The rasterise + vision path is gated by `isVisionOcrAvailable()` and the
 * `PEARSON_PDF_OCR` env var. When neither is set we degrade to the original
 * "looks scanned" warning so the system still runs offline.
 */
import fs from "node:fs/promises";
import { pdfToPng } from "pdf-to-png-converter";
import { log, logError, timed } from "../log";
import { extractImageBuffer } from "./image";
import { isVisionOcrAvailable } from "./vision_ocr";

export type PdfResult = {
  text: string;
  pageCount: number;
  looksScanned: boolean;
  /** Number of pages we ran vision OCR on. */
  ocrPages: number;
  /** Average vision-OCR confidence across OCR'd pages (0-100), or null. */
  ocrConfidence: number | null;
  /** Fraction of pages routed through OCR (0-100). */
  ocrCoverage: number;
  /** Per-page char counts (useful for downstream chunking diagnostics). */
  pageCharCounts: number[];
};

// Document-level: if average text-layer yield is below this we treat the whole
// doc as scanned. Raised from a tighter threshold because real legal PDFs with
// just a header per page can hit 100+ chars even when the body is an image.
const SCANNED_CHARS_PER_PAGE = 150;

// Per-page rule: a page needs OCR if it's essentially empty OR its text is
// watermark-dominated. Pages with sparse-but-legitimate content (e.g. a
// divider / cover page) are kept as-is because pdf-parse already got them.
const NEARLY_EMPTY_THRESHOLD = 30;

const URL_WATERMARK_RX = /https?:\/\/[^\s]+/gi;
// Common per-page boilerplate phrases injected by sample-document mills.
const BOILERPLATE_RX =
  /\b(download\s+from|google\s+it|courtesy of|click here|visit\s+us|all rights reserved|sample\s+pdf)\b[:\-]?/gi;

function looksLikeWatermarkOnly(pageText: string): boolean {
  const trimmed = pageText.trim();
  if (trimmed.length === 0) return true;
  const stripped = trimmed
    .replace(URL_WATERMARK_RX, "")
    .replace(BOILERPLATE_RX, "")
    .replace(/[<>:\-\s|]+/g, " ")
    .trim();
  // If >70% of the page text is URL / boilerplate / punctuation, treat it as
  // a watermark-only page.
  return stripped.length / trimmed.length < 0.3;
}

/**
 * Run pdf-parse with a custom `pagerender` so we can collect per-page text
 * reliably (the default join collapses page boundaries with the same `\n\n`
 * pdf-parse uses internally between text items).
 */
async function pdfParsePerPage(
  buf: Buffer,
): Promise<{ perPage: string[]; pageCount: number }> {
  const pdfParse = (await import("pdf-parse")).default;
  const perPage: string[] = [];
  await pdfParse(buf, {
    // pagerender receives a pdfjs PageProxy. We render text content per page
    // and stash the result in `perPage` in page-order.
    pagerender: async (pageData: {
      getTextContent: (opts: { normalizeWhitespace: boolean }) => Promise<{
        items: { str: string }[];
      }>;
    }) => {
      const content = await pageData.getTextContent({
        normalizeWhitespace: true,
      });
      const text = content.items
        .map((it) => it.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      perPage.push(text);
      return text;
    },
  });
  return { perPage, pageCount: perPage.length };
}

export async function extractPdf(filePath: string): Promise<PdfResult> {
  const buf = await fs.readFile(filePath);

  const { perPage, pageCount } = await timed("pdf", "pdf-parse", () =>
    pdfParsePerPage(buf),
  );
  const rawText = perPage.join("\n\n").trim();
  const avgPerPage = pageCount > 0 ? rawText.length / pageCount : 0;
  const looksScanned = avgPerPage < SCANNED_CHARS_PER_PAGE;

  log("pdf", "text layer", {
    pageCount,
    chars: rawText.length,
    avgPerPage: Math.round(avgPerPage),
    looksScanned,
  });

  const pageCharCounts = perPage.map((t) => t.trim().length);

  // Identify pages that need OCR: nearly empty OR watermark-dominated. If the
  // whole doc reads as scanned (low avg per page), flag every page.
  const needsOcr: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    const t = perPage[i] ?? "";
    const trimmedLen = t.trim().length;
    if (
      trimmedLen < NEARLY_EMPTY_THRESHOLD ||
      looksLikeWatermarkOnly(t) ||
      (looksScanned && trimmedLen < SCANNED_CHARS_PER_PAGE)
    ) {
      needsOcr.push(i);
    }
  }

  log("pdf", "ocr candidates", {
    pageCount,
    needsOcr: needsOcr.length,
    visionAvailable: isVisionOcrAvailable(),
    ocrEnabled: process.env.PEARSON_PDF_OCR !== "0",
  });

  // If the whole doc is scanned but we have no OCR path, fall back to the
  // old behaviour — surface a clear hint to the operator and return what we have.
  if (needsOcr.length === pageCount && !isVisionOcrAvailable()) {
    return {
      text: `${rawText}\n\n[Pearson: this PDF appears to be scanned (~${Math.round(avgPerPage)} chars/page across ${pageCount} pages). Vision OCR is unavailable — set OPENAI_API_KEY (and optionally PEARSON_VISION_MODEL) to enable handwriting OCR.]`,
      pageCount,
      looksScanned: true,
      ocrPages: 0,
      ocrConfidence: null,
      ocrCoverage: 0,
      pageCharCounts,
    };
  }

  // If OCR explicitly disabled via env, skip.
  if (process.env.PEARSON_PDF_OCR === "0" || needsOcr.length === 0) {
    return {
      text: rawText,
      pageCount,
      looksScanned,
      ocrPages: 0,
      ocrConfidence: null,
      ocrCoverage: 0,
      pageCharCounts,
    };
  }

  // Rasterise + OCR the scanned pages.
  const maxPages = Number(process.env.PEARSON_PDF_OCR_MAX_PAGES ?? "40");
  const pagesToOcr = needsOcr.slice(0, maxPages);
  if (pagesToOcr.length < needsOcr.length) {
    log("pdf", "ocr page cap", {
      total: needsOcr.length,
      capped: pagesToOcr.length,
      max: maxPages,
    });
  }

  // pdf-to-png-converter uses 1-based page numbers.
  const pngs = await timed(
    "pdf",
    "rasterise",
    () =>
      pdfToPng(buf, {
        pagesToProcess: pagesToOcr.map((i) => i + 1),
        viewportScale: Number(process.env.PEARSON_PDF_OCR_SCALE ?? "2.0"),
        outputFolder: undefined,
        outputFileMaskFunc: undefined,
        disableFontFace: true,
        useSystemFonts: false,
      }),
    { pages: pagesToOcr.length },
  );

  // OCR pages in parallel — each call is dominated by network round-trip to
  // OpenAI, so concurrency 6 cuts wall-clock time ~6x with safe rate-limit
  // headroom for tier-1 accounts. Cap via PEARSON_PDF_OCR_CONCURRENCY.
  const concurrency = Math.max(
    1,
    Number(process.env.PEARSON_PDF_OCR_CONCURRENCY ?? "6"),
  );
  const ocrTextByPage = new Map<number, string>();
  const ocrConfidenceByPage = new Map<number, number>();
  let okCount = 0;
  let dispatched = 0;
  const batches: (typeof pngs)[] = [];
  for (let i = 0; i < pngs.length; i += concurrency) {
    batches.push(pngs.slice(i, i + concurrency));
  }
  for (const batch of batches) {
    const results = await Promise.allSettled(
      batch.map(async (png) => {
        if (!png.content) return { idx: -1, text: "", confidence: 0 };
        const pageIdx = png.pageNumber - 1;
        const r = await extractImageBuffer(png.content, {
          pageHint: `page ${png.pageNumber}/${pageCount}`,
        });
        return { idx: pageIdx, text: r.text.trim(), confidence: r.confidence };
      }),
    );
    for (const res of results) {
      if (res.status === "fulfilled" && res.value.idx >= 0 && res.value.text.length > 0) {
        ocrTextByPage.set(res.value.idx, res.value.text);
        ocrConfidenceByPage.set(res.value.idx, res.value.confidence);
        okCount++;
      } else if (res.status === "rejected") {
        logError("pdf", "ocr page failed", res.reason);
      }
    }
    dispatched += batch.length;
    log("pdf", "ocr progress", {
      done: dispatched,
      total: pngs.length,
      ok: okCount,
    });
  }
  log("pdf", "ocr pages done", {
    requested: pagesToOcr.length,
    succeeded: okCount,
  });

  // Merge: prefer OCR text on the pages we flagged as needing it; otherwise
  // keep the text-layer output untouched.
  const mergedPages: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    const ocr = ocrTextByPage.get(i);
    const orig = perPage[i] ?? "";
    const trimmedLen = orig.trim().length;
    const origIsJunk =
      trimmedLen < NEARLY_EMPTY_THRESHOLD || looksLikeWatermarkOnly(orig);
    if (ocr && origIsJunk) {
      mergedPages.push(ocr);
    } else if (trimmedLen > 0 && !origIsJunk) {
      mergedPages.push(orig);
    } else if (ocr) {
      mergedPages.push(ocr);
    } else {
      mergedPages.push("");
    }
  }

  const mergedText = mergedPages
    .map((t, i) => (t ? `--- Page ${i + 1} ---\n${t}` : ""))
    .filter(Boolean)
    .join("\n\n");

  const avgConfidence =
    okCount > 0
      ? Array.from(ocrConfidenceByPage.values()).reduce((a, b) => a + b, 0) /
        okCount
      : null;

  return {
    text: mergedText,
    pageCount,
    looksScanned,
    ocrPages: okCount,
    ocrConfidence: avgConfidence,
    ocrCoverage: pageCount > 0 ? (okCount / pageCount) * 100 : 0,
    pageCharCounts: mergedPages.map((p) => p.length),
  };
}
