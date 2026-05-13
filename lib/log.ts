/**
 * Tiny step-logger.
 *
 * `log("scope", "message", { ...kv })` prints
 *   [hh:mm:ss.mmm] [scope] message key=value key=value
 *
 * Silence everything by setting PEARSON_LOG=0 (tests do this in tests/setup.ts).
 * No external deps; uses console.log so it interleaves with Next.js server logs.
 */
const enabled = () => process.env.PEARSON_LOG !== "0";

function ts(): string {
  const d = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function fmtKv(kv?: Record<string, unknown>): string {
  if (!kv) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(kv)) {
    if (v === undefined) continue;
    let s: string;
    if (v === null) s = "null";
    else if (typeof v === "string") s = v.length > 80 ? `"${v.slice(0, 77)}…"` : `"${v}"`;
    else if (typeof v === "number" || typeof v === "boolean") s = String(v);
    else s = JSON.stringify(v);
    parts.push(`${k}=${s}`);
  }
  return parts.length ? " " + parts.join(" ") : "";
}

export function log(scope: string, message: string, kv?: Record<string, unknown>): void {
  if (!enabled()) return;
  console.log(`[${ts()}] [${scope}] ${message}${fmtKv(kv)}`);
}

export function logError(
  scope: string,
  message: string,
  err: unknown,
  kv?: Record<string, unknown>,
): void {
  if (!enabled()) return;
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[${ts()}] [${scope}] ${message}${fmtKv({ ...kv, err: msg })}`);
}

/** Time the awaited work and emit `<scope> <label> done ms=…`. */
export async function timed<T>(
  scope: string,
  label: string,
  fn: () => Promise<T>,
  kv?: Record<string, unknown>,
): Promise<T> {
  const t0 = Date.now();
  log(scope, `${label} start`, kv);
  try {
    const out = await fn();
    log(scope, `${label} done`, { ...kv, ms: Date.now() - t0 });
    return out;
  } catch (err) {
    logError(scope, `${label} failed`, err, { ...kv, ms: Date.now() - t0 });
    throw err;
  }
}
