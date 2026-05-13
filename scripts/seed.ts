/**
 * Seed the local store with all sample documents.
 *
 * Run with: `pnpm seed` / `npm run seed`. Idempotent — re-running ingests
 * fresh copies (each call assigns a new document id; old copies remain in
 * the DB unless you wipe `data/`).
 *
 * The script also tries to render one synthetic "scanned" PNG via sharp +
 * SVG so reviewers can exercise the OCR path without supplying their own
 * scan. If rendering fails (e.g., the host's libvips lacks SVG text support),
 * we log a friendly message and move on — the .txt samples still demonstrate
 * the full pipeline.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { ingestDocument } from "../lib/ingestion/pipeline";
import { terminateOcr } from "../lib/ingestion/image";

const SAMPLES_DIR = path.join(process.cwd(), "samples", "documents");

async function trySynthesisePNG(): Promise<string | null> {
  // Render a deliberately noisy PNG with legal text so reviewers can drive
  // the OCR path without finding their own scan. Wrapped in try/catch — if
  // the host's libvips can't rasterise SVG text we skip without failing.
  try {
    const sharp = (await import("sharp")).default;
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="900" height="640">
        <rect width="900" height="640" fill="#f5f1e6"/>
        <g font-family="Courier, monospace" fill="#2b2b2b">
          <text x="40" y="60" font-size="22" font-weight="700">MEMORANDUM OF UNDERSTANDING</text>
          <text x="40" y="100" font-size="16">Between: PEARSON SPECTER LITT LLP ("PSL")</text>
          <text x="40" y="124" font-size="16">And:     Reynolds Holdings, Inc. ("Reynolds")</text>
          <text x="40" y="148" font-size="16">Dated:   11 November 2024</text>
          <text x="40" y="200" font-size="16">1. PSL shall provide legal advisory services to</text>
          <text x="40" y="220" font-size="16">   Reynolds for a fixed fee of USD 850,000.00</text>
          <text x="40" y="240" font-size="16">   payable in four quarterly instalments.</text>
          <text x="40" y="280" font-size="16">2. Either party may terminate this MOU on</text>
          <text x="40" y="300" font-size="16">   thirty (30) days written notice.</text>
          <text x="40" y="340" font-size="16">3. The engagement covers Matter No. PSL-2024-0921</text>
          <text x="40" y="360" font-size="16">   relating to property at Plot No. 23, Block C,</text>
          <text x="40" y="380" font-size="16">   Wall Street, Manhattan.</text>
          <text x="40" y="440" font-size="14">Signed: /s/ Harvey Specter        /s/ J. Reynolds</text>
        </g>
        <g stroke="#7a6e58" stroke-width="0.7" opacity="0.35">
          <line x1="0" y1="200" x2="900" y2="205"/>
          <line x1="0" y1="320" x2="900" y2="318"/>
          <line x1="0" y1="450" x2="900" y2="455"/>
        </g>
      </svg>`;
    const buf = await sharp(Buffer.from(svg))
      .png()
      .modulate({ brightness: 0.95, saturation: 0.6 })
      .blur(0.4)
      .toBuffer();
    const outPath = path.join(SAMPLES_DIR, "memorandum_scanned.png");
    await fs.writeFile(outPath, buf);
    return outPath;
  } catch (err) {
    console.warn(
      "[seed] Skipping synthetic scanned-PNG generation:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

async function mimeFor(filename: string): Promise<string> {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".pdf":
      return "application/pdf";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".tif":
    case ".tiff":
      return "image/tiff";
    case ".webp":
      return "image/webp";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".md":
      return "text/markdown";
    default:
      return "text/plain";
  }
}

async function main() {
  await trySynthesisePNG();
  const files = await fs.readdir(SAMPLES_DIR);
  files.sort();

  console.log(`\nIngesting ${files.length} sample file(s) from ${SAMPLES_DIR}\n`);

  for (const f of files) {
    const full = path.join(SAMPLES_DIR, f);
    const stat = await fs.stat(full);
    if (!stat.isFile()) continue;
    const bytes = await fs.readFile(full);
    try {
      const doc = await ingestDocument({
        filename: f,
        mime: await mimeFor(f),
        bytes,
      });
      console.log(
        `  ✓ ${f.padEnd(34)} status=${doc.status} ocr=${doc.ocrUsed ? "yes" : "no"} ` +
          `parties=${doc.structured?.parties?.length ?? 0} dates=${doc.structured?.dates?.length ?? 0}`,
      );
    } catch (err) {
      console.error(`  ✗ ${f}:`, err instanceof Error ? err.message : err);
    }
  }
  await terminateOcr();
  console.log("\nDone. Run `npm run dev` to open the workbench at http://localhost:3000\n");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
