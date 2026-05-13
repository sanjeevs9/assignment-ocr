import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Each test run gets a fresh temp data dir so tests don't share state.
const tmp = mkdtempSync(path.join(os.tmpdir(), "pearson-test-"));
process.env.PEARSON_DATA_DIR = tmp;
process.env.PEARSON_DB_PATH = path.join(tmp, "test.sqlite");
// Silence step logs during tests; override per-test with PEARSON_LOG=1 if needed.
process.env.PEARSON_LOG = process.env.PEARSON_LOG ?? "0";
