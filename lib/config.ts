import path from "node:path";

const dataDir = process.env.PEARSON_DATA_DIR ?? path.join(process.cwd(), "data");

export const config = {
  dataDir,
  dbPath:
    process.env.PEARSON_DB_PATH ??
    path.join(process.cwd(), "data", "pearson.sqlite"),
  uploadDir: path.join(dataDir, "uploads"),
  modelDraft: process.env.PEARSON_DRAFT_MODEL ?? "gpt-4.1-mini",
  modelAnalysis: process.env.PEARSON_ANALYSIS_MODEL ?? "gpt-4.1-mini",
  embedModel: process.env.PEARSON_EMBED_MODEL ?? "Xenova/all-MiniLM-L6-v2",
  hasOpenAIKey: Boolean(process.env.OPENAI_API_KEY),
} as const;

export type Config = typeof config;
