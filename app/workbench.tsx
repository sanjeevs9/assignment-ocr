"use client";
import { Children, cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  DRAFT_LABELS,
  DRAFT_TYPES,
  type DocumentRecord,
  type DraftRecord,
  type DraftType,
  type PatternRecord,
} from "@/lib/types";

type EvidenceEntry = {
  tag: string;
  chunkId: string;
  documentId?: string;
  documentFilename?: string;
  chunkIndex?: number;
  text?: string;
  startChar?: number;
  endChar?: number;
  missing?: boolean;
};

type DraftBundle = {
  draft: DraftRecord;
  evidence: EvidenceEntry[];
  inspection: {
    resolved: { tag: string; chunkId: string }[];
    broken: string[];
    citationCount: number;
    citationDensity: number;
  };
};

type ImprovementResult = {
  event: {
    id: string;
    diff: { similarity: number };
    patternsExtracted: PatternRecord[];
  };
  improvement: { rendered: string; appliedCount: number };
};

/**
 * Pretty-render an evidence chunk's text. Strips chunker artefacts so the
 * reviewer sees prose rather than `--- Page 14 ---` markers and stray code
 * fences. Page boundaries become small inline chips; `[diagram: …]` markers
 * are styled in italic so they read like editorial notes.
 */
function renderChunkBody(text: string): ReactNode {
  // Drop triple-backtick fences entirely — they exist only because the
  // upstream pipeline emits page separators around them.
  const cleaned = text.replace(/```/g, "").trim();

  // Split into a flat array of strings + chips for page markers, and italic
  // notes for [diagram: …] markers.
  const tokens: ReactNode[] = [];
  let cursor = 0;
  const re = /(?:---\s*Page\s+(\d+)\s*---|\[diagram:\s*([^\]]+)\])/gi;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(cleaned)) !== null) {
    if (m.index > cursor) {
      tokens.push(<span key={key++}>{cleaned.slice(cursor, m.index)}</span>);
    }
    if (m[1]) {
      tokens.push(
        <span key={key++} className="page-chip">
          Page {m[1]}
        </span>,
      );
    } else if (m[2]) {
      tokens.push(
        <em key={key++} className="diagram-note">
          diagram: {m[2].trim()}
        </em>,
      );
    }
    cursor = m.index + m[0].length;
  }
  if (cursor < cleaned.length) {
    tokens.push(<span key={key++}>{cleaned.slice(cursor)}</span>);
  }
  return tokens;
}

export function Workbench() {
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [draftType, setDraftType] = useState<DraftType>("case_fact_summary");
  const [instructions, setInstructions] = useState("");
  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editedContent, setEditedContent] = useState("");
  const [bundle, setBundle] = useState<DraftBundle | null>(null);
  const [patterns, setPatterns] = useState<PatternRecord[]>([]);
  const [rightTab, setRightTab] = useState<"evidence" | "patterns">("evidence");
  const [lastLearned, setLastLearned] = useState<ImprovementResult | null>(null);
  const [uploading, setUploading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshDocs = useCallback(async () => {
    const r = await fetch("/api/documents");
    const j = await r.json();
    setDocuments(j.documents);
  }, []);

  const refreshPatterns = useCallback(async () => {
    const r = await fetch(`/api/patterns?scope=${draftType}`);
    const j = await r.json();
    setPatterns(j.patterns);
  }, [draftType]);

  useEffect(() => {
    refreshDocs();
  }, [refreshDocs]);

  useEffect(() => {
    refreshPatterns();
  }, [refreshPatterns]);

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    const fd = new FormData();
    for (const f of Array.from(files)) fd.append("file", f);
    try {
      await fetch("/api/documents", { method: "POST", body: fd });
      await refreshDocs();
    } finally {
      setUploading(false);
    }
  };

  const loadSamples = async () => {
    setSeeding(true);
    try {
      const r = await fetch("/api/documents/seed", { method: "POST" });
      const j = await r.json();
      if (!r.ok) {
        alert(j.error ?? "Failed to load samples");
        return;
      }
      await refreshDocs();
      if (j.errors?.length > 0) {
        alert(
          `Loaded ${j.ingested} sample(s). ${j.errors.length} failed:\n` +
            j.errors
              .map((e: { filename: string; error: string }) => `${e.filename}: ${e.error}`)
              .join("\n"),
        );
      }
    } finally {
      setSeeding(false);
    }
  };

  const generate = async () => {
    if (selected.size === 0) return;
    setGenerating(true);
    setLastLearned(null);
    try {
      const r = await fetch("/api/drafts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          draftType,
          documentIds: Array.from(selected),
          instructions: instructions || undefined,
        }),
      });
      const j = await r.json();
      if (!r.ok) {
        alert(j.error ?? "Generation failed");
        return;
      }
      // Re-fetch to get full evidence resolution.
      const r2 = await fetch(`/api/drafts/${j.draft.id}`);
      const bundle = (await r2.json()) as DraftBundle;
      setBundle(bundle);
      setEditedContent(bundle.draft.content);
      setEditing(false);
    } finally {
      setGenerating(false);
    }
  };

  const saveEdit = async () => {
    if (!bundle) return;
    const r = await fetch(`/api/drafts/${bundle.draft.id}/edit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ editedContent }),
    });
    const j = (await r.json()) as ImprovementResult;
    setLastLearned(j);
    await refreshPatterns();
    setEditing(false);
    // Refresh draft bundle with edited content
    setBundle({
      ...bundle,
      draft: {
        ...bundle.draft,
        editedContent,
        editedAt: Date.now(),
      },
    });
    setRightTab("patterns");
  };

  const togglePattern = async (id: string, active: boolean) => {
    await fetch("/api/patterns", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, active }),
    });
    await refreshPatterns();
  };

  /** Jump to an evidence chunk by tag (used by linkified [C#] tags). */
  const jumpToEvidence = useCallback((tag: string) => {
    setRightTab("evidence");
    setTimeout(() => {
      document
        .getElementById(`ev-${tag}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }, []);

  /**
   * Walk a react-markdown child tree and replace bare "[C#]" strings with
   * clickable links into the evidence panel. Recurses into nested elements
   * (a paragraph with a bolded clause containing a citation, etc.).
   */
  const linkifyCitations = useCallback(
    (children: ReactNode): ReactNode => {
      return Children.map(children, (child, idx) => {
        if (typeof child === "string") {
          const parts = child.split(/(\[C\d+\])/g);
          if (parts.length === 1) return child;
          return parts.map((part, i) => {
            const m = part.match(/^\[C(\d+)\]$/);
            if (m) {
              const tag = `C${m[1]}`;
              return (
                <a
                  key={`${idx}-${i}`}
                  className="cite"
                  href={`#ev-${tag}`}
                  onClick={(e) => {
                    e.preventDefault();
                    jumpToEvidence(tag);
                  }}
                >
                  {tag}
                </a>
              );
            }
            return part;
          });
        }
        if (isValidElement(child)) {
          const el = child as ReactElement<{ children?: ReactNode }>;
          return cloneElement(el, {
            children: linkifyCitations(el.props.children),
          });
        }
        return child;
      });
    },
    [jumpToEvidence],
  );

  const markdownComponents = useMemo(
    () => ({
      p: ({ children }: { children?: ReactNode }) => (
        <p>{linkifyCitations(children)}</p>
      ),
      li: ({ children }: { children?: ReactNode }) => (
        <li>{linkifyCitations(children)}</li>
      ),
      h1: ({ children }: { children?: ReactNode }) => <h1>{linkifyCitations(children)}</h1>,
      h2: ({ children }: { children?: ReactNode }) => <h2>{linkifyCitations(children)}</h2>,
      h3: ({ children }: { children?: ReactNode }) => <h3>{linkifyCitations(children)}</h3>,
      h4: ({ children }: { children?: ReactNode }) => <h4>{linkifyCitations(children)}</h4>,
      strong: ({ children }: { children?: ReactNode }) => (
        <strong>{linkifyCitations(children)}</strong>
      ),
      em: ({ children }: { children?: ReactNode }) => (
        <em>{linkifyCitations(children)}</em>
      ),
      td: ({ children }: { children?: ReactNode }) => (
        <td>{linkifyCitations(children)}</td>
      ),
      th: ({ children }: { children?: ReactNode }) => (
        <th>{linkifyCitations(children)}</th>
      ),
    }),
    [linkifyCitations],
  );

  const draftMarkdown = useMemo(() => {
    if (!bundle) return null;
    return bundle.draft.editedContent ?? bundle.draft.content;
  }, [bundle]);

  return (
    <div className="app">
      {/* LEFT — Document Library */}
      <div className="col">
        <h2>Documents</h2>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => upload(e.target.files)}
          accept=".pdf,.png,.jpg,.jpeg,.tif,.tiff,.webp,.docx,.txt,.md"
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading || seeding}
          style={{ width: "100%", marginBottom: 8 }}
        >
          {uploading ? "Uploading…" : "+ Upload"}
        </button>
        <button
          className="secondary"
          onClick={loadSamples}
          disabled={seeding || uploading}
          style={{ width: "100%", marginBottom: 12 }}
          title="Bulk-ingest the legal samples from samples/documents/"
        >
          {seeding ? "Loading samples…" : "Load Sample Documents"}
        </button>
        {documents.length === 0 && (
          <div style={{ color: "var(--muted)", fontSize: 13 }}>
            No documents yet. Upload PDFs, scans (PNG/JPG), DOCX, or plain text —
            or click <strong>Load Sample Documents</strong> to populate with the
            shipped legal-style fixtures.
          </div>
        )}
        {documents.map((d) => (
          <div
            key={d.id}
            className={`doc${selected.has(d.id) ? " selected" : ""}`}
            onClick={() => toggleSelected(d.id)}
          >
            <div className="name">{d.filename}</div>
            <div className="meta">
              <span className={`status-pill ${d.status}`}>{d.status}</span>{" "}
              {d.ocrUsed && (
                <span title="Average vision OCR confidence across OCR'd pages">
                  OCR conf {Math.round(d.ocrConfidence ?? 0)}%
                </span>
              )}{" "}
              · {Math.round(d.size / 1024)} KB
              {d.structured?.document_kind && (
                <>
                  {" · "}
                  <em>{d.structured.document_kind}</em>
                </>
              )}
            </div>
            {d.structured && (
              <div className="meta" style={{ marginTop: 4 }}>
                {d.structured.parties && d.structured.parties.length > 0 && (
                  <div>
                    <b>Parties:</b> {d.structured.parties.slice(0, 3).join(", ")}
                  </div>
                )}
                {d.structured.dates && d.structured.dates.length > 0 && (
                  <div>
                    <b>Dates:</b> {d.structured.dates.slice(0, 3).join(", ")}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* CENTER — Draft */}
      <div className="col">
        <h2>Draft</h2>
        <div className="draft">
          <div className="toolbar">
            <select
              value={draftType}
              onChange={(e) => setDraftType(e.target.value as DraftType)}
            >
              {DRAFT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {DRAFT_LABELS[t]}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Optional instructions (e.g. focus on damages)"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              style={{ flex: 1, minWidth: 200 }}
            />
            <button onClick={generate} disabled={generating || selected.size === 0}>
              {generating ? "Drafting…" : "Generate Draft"}
            </button>
          </div>
          {selected.size === 0 && !bundle && (
            <div style={{ color: "var(--muted)", fontSize: 13 }}>
              Select one or more documents on the left, then generate a draft.
            </div>
          )}
        </div>

        {bundle && (
          <div className="draft">
            <div className="toolbar">
              <strong>{DRAFT_LABELS[bundle.draft.draftType]}</strong>
              <span style={{ color: "var(--muted)", fontSize: 12 }}>
                {bundle.inspection.citationCount} citations · {bundle.evidence.length} evidence chunks
                {bundle.inspection.broken.length > 0 && (
                  <span style={{ color: "var(--bad)" }}>
                    {" "}· {bundle.inspection.broken.length} unresolved
                  </span>
                )}
              </span>
              <span style={{ flex: 1 }} />
              {!editing && (
                <button className="secondary" onClick={() => setEditing(true)}>
                  Edit
                </button>
              )}
              {editing && (
                <>
                  <button className="secondary" onClick={() => {
                    setEditing(false);
                    setEditedContent(bundle.draft.editedContent ?? bundle.draft.content);
                  }}>
                    Cancel
                  </button>
                  <button onClick={saveEdit}>Save Edit & Learn</button>
                </>
              )}
            </div>

            {editing ? (
              <textarea
                value={editedContent}
                onChange={(e) => setEditedContent(e.target.value)}
              />
            ) : (
              <div className="draft-content markdown-body">
                {draftMarkdown && (
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={markdownComponents}
                  >
                    {draftMarkdown}
                  </ReactMarkdown>
                )}
              </div>
            )}
          </div>
        )}

        {lastLearned && (
          <div className="draft" style={{ borderColor: "var(--good)" }}>
            <strong>System learned from your edit.</strong>
            <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}>
              Edit similarity: {(lastLearned.event.diff.similarity * 100).toFixed(1)}% ·{" "}
              {lastLearned.event.patternsExtracted.length} pattern(s) reinforced or added ·{" "}
              {lastLearned.improvement.appliedCount} active rules will inform the next draft.
            </div>
            {lastLearned.event.patternsExtracted.length > 0 && (
              <ul style={{ marginTop: 8, marginBottom: 0 }}>
                {lastLearned.event.patternsExtracted.map((p) => (
                  <li key={p.id} style={{ fontSize: 13 }}>
                    <span className="cat" style={{ marginRight: 6 }}>{p.category}</span>
                    {p.rule}{" "}
                    <span style={{ color: "var(--muted)" }}>(×{p.observations})</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* RIGHT — Evidence + Patterns */}
      <div className="col">
        <div className="toolbar">
          <button
            className={rightTab === "evidence" ? "" : "secondary"}
            onClick={() => setRightTab("evidence")}
          >
            Evidence
          </button>
          <button
            className={rightTab === "patterns" ? "" : "secondary"}
            onClick={() => setRightTab("patterns")}
          >
            Patterns ({patterns.filter((p) => p.active).length})
          </button>
        </div>

        {rightTab === "evidence" && (
          <>
            <h2>Evidence Chunks</h2>
            {!bundle && (
              <div style={{ color: "var(--muted)", fontSize: 13 }}>
                Evidence appears here once you generate a draft.
              </div>
            )}
            {bundle?.evidence.map((e) => (
              <div className="evidence" id={`ev-${e.tag}`} key={e.tag}>
                <div style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--muted)" }}>
                  [{e.tag}] {e.documentFilename ?? "(unknown)"}
                  {e.chunkIndex !== undefined && (
                    <> · chunk #{e.chunkIndex} · chars {e.startChar}–{e.endChar}</>
                  )}
                </div>
                <div style={{ marginTop: 6 }}>
                  {e.text ? renderChunkBody(e.text) : "(chunk missing)"}
                </div>
              </div>
            ))}
          </>
        )}

        {rightTab === "patterns" && (
          <>
            <h2>Learned Patterns ({DRAFT_LABELS[draftType]})</h2>
            {patterns.length === 0 && (
              <div style={{ color: "var(--muted)", fontSize: 13 }}>
                No patterns yet. Edit a draft and save — the system will mine
                reusable rules from your changes.
              </div>
            )}
            {patterns.map((p) => (
              <div className="pattern" key={p.id}>
                <span className="cat">{p.category}</span>
                <div>{p.rule}</div>
                <div className="meta">
                  ×{p.observations} · {p.scope === "global" ? "global" : p.scope} ·{" "}
                  last seen {new Date(p.lastSeen).toLocaleDateString()}{" "}
                  <button
                    className="secondary"
                    style={{ float: "right", fontSize: 11, padding: "2px 6px" }}
                    onClick={() => togglePattern(p.id, !p.active)}
                  >
                    {p.active ? "Deactivate" : "Activate"}
                  </button>
                </div>
                {p.examples.length > 0 && (
                  <details style={{ marginTop: 6, fontSize: 12 }}>
                    <summary style={{ cursor: "pointer", color: "var(--muted)" }}>
                      {p.examples.length} example{p.examples.length === 1 ? "" : "s"}
                    </summary>
                    <ul style={{ margin: "4px 0 0 0", paddingLeft: 16 }}>
                      {p.examples.map((ex, i) => (
                        <li key={i}>{ex}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
