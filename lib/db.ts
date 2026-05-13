import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";

let _db: Database.Database | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploaded_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  extracted_text TEXT,
  page_count INTEGER,
  structured TEXT,
  ocr_used INTEGER DEFAULT 0,
  ocr_confidence REAL,
  error TEXT
);

CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  page INTEGER,
  start_char INTEGER NOT NULL,
  end_char INTEGER NOT NULL,
  embedding BLOB,
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS chunks_doc_idx ON chunks(document_id);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  draft_type TEXT NOT NULL,
  instructions TEXT,
  document_ids TEXT NOT NULL,
  content TEXT NOT NULL,
  evidence TEXT NOT NULL,
  patterns_applied TEXT,
  created_at INTEGER NOT NULL,
  edited_content TEXT,
  edited_at INTEGER
);

CREATE TABLE IF NOT EXISTS patterns (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  rule TEXT NOT NULL,
  scope TEXT NOT NULL,
  examples TEXT NOT NULL,
  observations INTEGER NOT NULL DEFAULT 1,
  last_seen INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS patterns_scope_idx ON patterns(scope, active);

CREATE TABLE IF NOT EXISTS edit_events (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL,
  diff TEXT NOT NULL,
  patterns_extracted TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (draft_id) REFERENCES drafts(id)
);
`;

export function getDb(): Database.Database {
  if (_db) return _db;
  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(config.uploadDir))
    fs.mkdirSync(config.uploadDir, { recursive: true });

  const db = new Database(config.dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  _db = db;
  return db;
}

export function resetDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}

export function floatArrayToBuffer(arr: Float32Array): Buffer {
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

export function bufferToFloatArray(buf: Buffer): Float32Array {
  return new Float32Array(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  );
}
