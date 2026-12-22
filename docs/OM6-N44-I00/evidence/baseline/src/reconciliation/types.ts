export type RetrievalState = 'complete' | 'partial' | 'failed' | 'unknown' | 'malformed';
export type FieldState = 'absent' | 'empty' | 'present' | 'malformed';
export interface ObservationStatus {
  complete: boolean;
  errors: string[];
  unavailable: string[];
}

export interface SourceIdentity {
  citekey: string | null;
  uri: string | null;
  itemKey: string | null;
}

export interface SourceAnnotation {
  attachmentKey: string | null;
  id: string | null;
  type?: string;
  text?: string;
  comment?: string;
  color?: string;
  attachmentLabel?: string;
  pageLabel?: string;
  pageIndex?: number | null;
  sourceLink?: string;
  asset?: SourceAsset | null;
  [key: string]: unknown;
}

export interface SourceAsset {
  sourcePath: string | null;
  bytes: Uint8Array | null;
  mimeType?: string;
}

export interface SourceAttachment {
  key: string | null;
  label: string;
  annotations: SourceAnnotation[];
  annotationsState: FieldState;
  retrieval: RetrievalState;
  errors: string[];
}

export interface NormalizedSource {
  identity: SourceIdentity;
  bibliographic: Record<string, unknown>;
  bibliographicState: FieldState;
  importedNotes: { state: FieldState; value: string | null };
  attachmentsState: FieldState;
  attachments: SourceAttachment[];
  retrieval: RetrievalState;
  errors: string[];
}

export interface ExistingNote {
  path: string;
  kind: 'file' | 'directory';
  content?: string;
  bytes?: Uint8Array;
}

export interface RepositorySnapshot {
  root: string;
  entries: ExistingNote[];
  observation: ObservationStatus;
  assetObservation?: ObservationStatus;
  symlinkSafety: 'unverified' | 'verified';
}

export type AnnotationChange = {
  identity: string;
  current?: SourceAnnotation;
  existing?: string;
  reason?: string;
};

interface PlanSummary {
  source: SourceIdentity;
  existingNote: string | null;
  annotations: {
    added: AnnotationChange[];
    unchanged: AnnotationChange[];
    changed: AnnotationChange[];
    deleted: AnnotationChange[];
    invalid: AnnotationChange[];
    indeterminate: AnnotationChange[];
  };
  differences: string[];
  assets: Array<{
    identity: string;
    destination: string | null;
    permanentLink: string | null;
    operation: 'create' | 'reuse' | 'conflict' | 'missing';
    digest: string | null;
  }>;
  requiredDirectories: string[];
  conflicts: string[];
}

export type ReconciliationPlan =
  | (PlanSummary & { action: 'refuse'; executable: false; destination: null })
  | (PlanSummary & { action: 'noop'; executable: true; destination: string; preconditions: ExecutionPrecondition[]; sessionTime: null; operations: { note: 'none'; assets: []; session: null } })
  | (PlanSummary & { action: 'create'; executable: true; destination: string; preconditions: ExecutionPrecondition[]; sessionTime: string | null; operations: { note: 'create'; assets: Array<{ path: string; digest: string; operation: 'create' | 'reuse' }>; session: string | null } })
  | (PlanSummary & { action: 'append'; executable: true; destination: string; preconditions: ExecutionPrecondition[]; sessionTime: string | null; operations: { note: 'append'; assets: Array<{ path: string; digest: string; operation: 'create' | 'reuse' }>; session: string | null } });

export type ExecutionPrecondition =
  | { kind: 'repository-complete'; root: string; sha256: string }
  | { kind: 'asset-repository-complete'; root: string; sha256: string }
  | { kind: 'note-identity-and-digest'; path: string; citekey: string; uri: string; sha256: string }
  | { kind: 'destination-absent'; path: string }
  | { kind: 'asset-absent'; path: string }
  | { kind: 'asset-digest'; path: string; sha256: string }
  | { kind: 'source-revision'; citekey: string; uri: string; sha256: string }
  | { kind: 'contained-path'; path: string; root: string; symlinkCheckRequired: true }
  | { kind: 'directory-state'; path: string; root: string; state: 'existing-directory' | 'absent' }
  | { kind: 'batch-collision-free'; paths: string[] };
