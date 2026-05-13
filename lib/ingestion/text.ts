import fs from "node:fs/promises";

export async function extractTextFile(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  // Try utf-8 first, then latin1 fallback for legacy encodings.
  let s = buf.toString("utf8");
  if (s.includes("�")) s = buf.toString("latin1");
  return s;
}
