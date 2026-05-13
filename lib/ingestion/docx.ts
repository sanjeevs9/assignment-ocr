import fs from "node:fs/promises";
import mammoth from "mammoth";

export async function extractDocx(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  const out = await mammoth.extractRawText({ buffer: buf });
  return out.value;
}
