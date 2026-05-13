export type DraftType =
  | "case_fact_summary"
  | "title_review"
  | "notice_summary"
  | "document_checklist"
  | "internal_memo";

export const DRAFT_TYPES: DraftType[] = [
  "case_fact_summary",
  "title_review",
  "notice_summary",
  "document_checklist",
  "internal_memo",
];

export const DRAFT_LABELS: Record<DraftType, string> = {
  case_fact_summary: "Case Fact Summary",
  title_review: "Title Review",
  notice_summary: "Notice Summary",
  document_checklist: "Document Checklist",
  internal_memo: "Internal Memo",
};

export type DocumentStatus = "pending" | "processing" | "ready" | "error";

export type StructuredFields = {
  parties?: string[];
  dates?: string[];
  monetary_amounts?: string[];
  case_numbers?: string[];
  property_references?: string[];
  document_kind?: string;
  jurisdiction?: string;
  counsel?: string[];
};

export type DocumentRecord = {
  id: string;
  filename: string;
  mime: string;
  size: number;
  uploadedAt: number;
  status: DocumentStatus;
  extractedText: string | null;
  pageCount: number | null;
  structured: StructuredFields | null;
  ocrUsed: boolean;
  ocrConfidence: number | null;
  error: string | null;
};

export type Chunk = {
  id: string;
  documentId: string;
  chunkIndex: number;
  text: string;
  page: number | null;
  startChar: number;
  endChar: number;
};

export type ScoredChunk = Chunk & {
  score: number;
  bm25Score: number;
  denseScore: number;
};

export type EvidenceMap = Record<string, string>;

export type AppliedPattern = {
  id: string;
  rule: string;
  category: PatternCategory;
};

export type DraftRecord = {
  id: string;
  draftType: DraftType;
  instructions: string | null;
  documentIds: string[];
  content: string;
  evidence: EvidenceMap;
  patternsApplied: AppliedPattern[];
  createdAt: number;
  editedContent: string | null;
  editedAt: number | null;
};

export type PatternCategory =
  | "style"
  | "structure"
  | "content"
  | "phrasing"
  | "citation";

export const PATTERN_CATEGORIES: PatternCategory[] = [
  "style",
  "structure",
  "content",
  "phrasing",
  "citation",
];

export type PatternRecord = {
  id: string;
  category: PatternCategory;
  rule: string;
  scope: DraftType | "global";
  examples: string[];
  observations: number;
  lastSeen: number;
  createdAt: number;
  active: boolean;
};

export type EditEvent = {
  id: string;
  draftId: string;
  diff: DiffSummary;
  patternsExtracted: PatternRecord[];
  createdAt: number;
};

export type DiffSegment = {
  kind: "added" | "removed" | "unchanged";
  text: string;
};

export type DiffSummary = {
  segments: DiffSegment[];
  addedSentences: string[];
  removedSentences: string[];
  similarity: number;
};
