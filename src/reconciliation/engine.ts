import { createHash } from 'crypto';
import { isAlias, isMap, isScalar, parseDocument } from 'yaml';

import {
  AnnotationChange,
  ExistingNote,
  ExecutionPrecondition,
  NormalizedSource,
  ReconciliationPlan,
  RepositorySnapshot,
  SourceAnnotation,
} from './types';

// Physical Markdown observations preserve an initial UTF-8 BOM. Recognize it
// only as an optional first byte marker; all parsed and stored content stays exact.
const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const FINGERPRINT_VERSION = 'zotero-source-v1';
const lexical = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

function canonical(value: unknown): string {
  if (value === undefined) return '["undefined"]';
  if (value === null) return '["null"]';
  if (typeof value === 'string') return `["string",${JSON.stringify(value)}]`;
  if (typeof value === 'boolean') return `["boolean",${value ? 'true' : 'false'}]`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Canonical source data contains a non-finite number');
    return `["number",${JSON.stringify(value)}]`;
  }
  if (value instanceof Uint8Array) return `["bytes-sha256",${JSON.stringify(createHash('sha256').update(value).digest('hex'))}]`;
  if (Array.isArray(value)) return `["array",[${value.map(canonical).join(',')}]]`;
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `["object",[${Object.keys(object).filter((key) => key !== 'sourcePath').sort().map((key) => `[${JSON.stringify(key)},${canonical(object[key])}]`).join(',')}]]`;
  }
  throw new Error(`Canonical source data contains unsupported ${typeof value}`);
}

export function sourceRevisionFingerprint(annotation: SourceAnnotation): string {
  const fields = ['attachmentKey', 'id', 'type', 'text', 'comment', 'color', 'attachmentLabel', 'pageLabel', 'pageIndex', 'sourceLink'] as const;
  const source: Record<string, unknown> = {};
  for (const field of fields) source[field] = annotation[field] === undefined ? { state: 'absent' } : { state: 'present', value: annotation[field] };
  if (!Object.prototype.hasOwnProperty.call(annotation, 'asset')) source.asset = { state: 'absent' };
  else if (annotation.asset === null) source.asset = { state: 'null' };
  else if (annotation.asset && typeof annotation.asset === 'object') source.asset = {
    state: 'present',
    mimeType: annotation.asset.mimeType === undefined ? { state: 'absent' } : { state: 'present', value: annotation.asset.mimeType },
    bytes: annotation.asset.bytes instanceof Uint8Array
      ? { state: 'available', sha256: createHash('sha256').update(annotation.asset.bytes).digest('hex') }
      : { state: 'unavailable' },
  };
  else source.asset = { state: 'malformed' };
  return createHash('sha256').update(`${FINGERPRINT_VERSION}\n${canonical(source)}`, 'utf8').digest('hex');
}

export function fingerprintMarker(annotation: SourceAnnotation): string {
  return `<!-- JoelOS annotation source-revision: ${FINGERPRINT_VERSION}:${sourceRevisionFingerprint(annotation)} -->`;
}

/** Canonical digest used by N4.2 source-revision execution preconditions. */
export function sourceObservationDigest(input: NormalizedSource): string {
  const source = normalizeSource(input);
  const annotationRevisions = source.attachments.flatMap((attachment) => attachment.annotations.map((annotation) => ({ id: annotationId(annotation), revision: sourceRevisionFingerprint(annotation) }))).sort((left, right) => lexical(String(left.id), String(right.id)));
  return createHash('sha256').update(`${FINGERPRINT_VERSION}\n${canonical({ identity: source.identity, retrieval: source.retrieval, attachmentsState: source.attachmentsState, attachments: source.attachments.map((attachment) => ({ key: attachment.key, label: attachment.label, annotationsState: attachment.annotationsState })).sort((left, right) => lexical(String(left.key), String(right.key))), bibliographic: { state: source.bibliographicState, value: source.bibliographic }, importedNotes: source.importedNotes, annotationRevisions })}`, 'utf8').digest('hex');
}

/** Canonical digest used by N4.2 repository-complete execution preconditions. */
export function repositoryObservationDigest(entries: ExistingNote[]): string {
  return createHash('sha256').update(canonical(entries.map((entry) => ({ path: entry.path, kind: entry.kind, content: entry.content === undefined ? null : createHash('sha256').update(entry.content).digest('hex') })).sort((left, right) => lexical(left.path, right.path)))).digest('hex');
}

/** Canonical digest used by N4.2 asset-repository-complete execution preconditions. */
export function assetObservationDigest(entries: ExistingNote[], bytes: Record<string, Uint8Array>): string {
  return createHash('sha256').update(canonical({ entries: entries.map((entry) => ({ path: entry.path, kind: entry.kind })).sort((left, right) => lexical(left.path, right.path)), bytes: Object.entries(bytes).map(([path, value]) => ({ path, sha256: createHash('sha256').update(value).digest('hex') })).sort((left, right) => lexical(left.path, right.path)) })).digest('hex');
}

export interface NoteInspection {
  path: string;
  citekey: string | null;
  uri: string | null;
  malformedIdentity: boolean;
  managed: boolean;
  managedMalformed: boolean;
  annotations: Map<string, string>;
  importSessions: string[];
  importedNotes: string | null;
  bibliography: string | null;
  /** Byte-preserving JavaScript string offset at the authoritative managed end marker. */
  annotationInsertionOffset: number | null;
}

export function normalizeSource(input: unknown): NormalizedSource {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    errors.push('Source record is malformed');
    input = {};
  }
  const rawInput = input as Record<string, unknown>;
  if (rawInput.errors !== undefined && (!Array.isArray(rawInput.errors) || rawInput.errors.some((item) => typeof item !== 'string'))) errors.push('Source errors field is malformed');
  if (Array.isArray(rawInput.errors)) errors.push(...rawInput.errors.filter((item): item is string => typeof item === 'string'));
  const retrievalState = (value: unknown): NormalizedSource['retrieval'] => {
    if (value === undefined) return 'unknown';
    if (value === 'complete' || value === 'partial' || value === 'failed') return value;
    return 'malformed';
  };
  const rawIdentity = rawInput.identity && typeof rawInput.identity === 'object' && !Array.isArray(rawInput.identity) ? rawInput.identity as Record<string, unknown> : {};
  if (rawInput.identity !== undefined && (!rawInput.identity || typeof rawInput.identity !== 'object' || Array.isArray(rawInput.identity))) errors.push('Source identity is malformed');
  const textIdentity = (value: unknown, name: string): string | null => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.trim() !== value) {
      errors.push(`Malformed ${name}`);
      return null;
    }
    return value;
  };
  const rawAttachments = rawInput.attachments;
  const attachments: NormalizedSource['attachments'] = [];
  if (rawAttachments !== undefined && !Array.isArray(rawAttachments)) {
    errors.push('Attachments are malformed');
  } else {
    for (const value of (rawAttachments ?? []) as unknown[]) {
      if (!value || typeof value !== 'object') {
        errors.push('An attachment record is malformed');
        continue;
      }
      const attachment = value as Record<string, unknown>;
      if (attachment.errors !== undefined && (!Array.isArray(attachment.errors) || attachment.errors.some((item) => typeof item !== 'string'))) errors.push('Attachment errors field is malformed');
      const attachmentErrors = Array.isArray(attachment.errors)
        ? attachment.errors.filter((item): item is string => typeof item === 'string')
        : [];
      const rawAnnotations = attachment.annotations;
      if (attachment.label !== undefined && typeof attachment.label !== 'string') errors.push('Attachment label is malformed');
      const annotations: SourceAnnotation[] = [];
      if (Array.isArray(rawAnnotations)) for (const item of rawAnnotations) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const annotation = item as Record<string, unknown>;
        const validStrings = ['id', 'attachmentKey', 'type', 'text', 'comment', 'color', 'attachmentLabel', 'pageLabel', 'sourceLink'];
        const assetValue = annotation.asset;
        const assetRecord = assetValue && typeof assetValue === 'object' && !Array.isArray(assetValue) ? assetValue as Record<string, unknown> : null;
        const assetMalformed = assetValue !== undefined && assetValue !== null && (!assetRecord || (assetRecord.sourcePath !== null && typeof assetRecord.sourcePath !== 'string') || (assetRecord.bytes !== null && !(assetRecord.bytes instanceof Uint8Array)) || (assetRecord.mimeType !== undefined && typeof assetRecord.mimeType !== 'string'));
        if (validStrings.some((key) => annotation[key] !== undefined && annotation[key] !== null && typeof annotation[key] !== 'string') || (annotation.pageIndex !== undefined && annotation.pageIndex !== null && (typeof annotation.pageIndex !== 'number' || !Number.isInteger(annotation.pageIndex) || annotation.pageIndex < 0)) || assetMalformed) {
          attachmentErrors.push('An annotation has malformed fields');
          continue;
        }
        if (assetRecord && assetRecord.bytes === null) attachmentErrors.push('Annotation asset bytes are unavailable');
        annotations.push(annotation as unknown as SourceAnnotation);
      }
      const malformedAnnotationCount = Array.isArray(rawAnnotations)
        ? rawAnnotations.filter((item) => !item || typeof item !== 'object').length
        : 0;
      const annotationsState = rawAnnotations === undefined
        ? 'absent' as const
        : !Array.isArray(rawAnnotations)
          ? 'malformed' as const
          : rawAnnotations.length === 0 ? 'empty' as const : 'present' as const;
      if (rawAnnotations !== undefined && !Array.isArray(rawAnnotations)) {
        attachmentErrors.push('Annotations are malformed');
      }
      if (malformedAnnotationCount) attachmentErrors.push(`${malformedAnnotationCount} annotation record(s) are malformed`);
      const retrieval = retrievalState(attachment.retrieval);
      attachments.push({
        key: textIdentity(attachment.key, 'attachment key'),
        label: typeof attachment.label === 'string' ? attachment.label : '',
        annotations,
        annotationsState,
        retrieval,
        errors: attachmentErrors,
      });
      if (retrieval !== 'complete') errors.push(`Attachment ${String(attachment.key ?? '(unknown)')} retrieval is ${retrieval}`);
      if (annotationsState === 'absent' || annotationsState === 'malformed') errors.push(`Attachment ${String(attachment.key ?? '(unknown)')} annotation collection is ${annotationsState}`);
      errors.push(...attachmentErrors);
    }
  }
  const attachmentKeys = attachments.map((attachment) => attachment.key).filter((key): key is string => !!key);
  if (new Set(attachmentKeys).size !== attachmentKeys.length) errors.push('Duplicate attachment identity');
  const noteValue = rawInput.importedNotes && typeof rawInput.importedNotes === 'object' && !Array.isArray(rawInput.importedNotes)
    ? ((rawInput.importedNotes as Record<string, unknown>).state === 'absent' ? undefined : (rawInput.importedNotes as Record<string, unknown>).value)
    : rawInput.importedNotes;
  const importedNotes: NormalizedSource['importedNotes'] = noteValue === undefined
    ? { state: 'absent' as const, value: null }
    : noteValue === null
      ? { state: 'malformed' as const, value: null }
      : typeof noteValue !== 'string'
        ? { state: 'malformed' as const, value: null }
        : noteValue.length === 0
          ? { state: 'empty' as const, value: '' }
          : { state: 'present' as const, value: noteValue };
  if (importedNotes.state === 'malformed') errors.push('Imported Zotero notes are malformed');
  const retrieval = retrievalState(rawInput.retrieval);
  if (retrieval !== 'complete') errors.push(`Source retrieval is ${retrieval}`);
  const bibliographicState = rawInput.bibliographic === undefined
    ? 'absent' as const
    : !rawInput.bibliographic || typeof rawInput.bibliographic !== 'object' || Array.isArray(rawInput.bibliographic) || Object.values(rawInput.bibliographic as Record<string, unknown>).some((value) => value !== null && value !== undefined && typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value)))
      ? 'malformed' as const
      : Object.keys(rawInput.bibliographic as Record<string, unknown>).length === 0 ? 'empty' as const : 'present' as const;
  const attachmentsState = rawAttachments === undefined
    ? 'absent' as const
    : !Array.isArray(rawAttachments)
      ? 'malformed' as const
      : rawAttachments.length === 0 ? 'empty' as const : 'present' as const;
  if (attachmentsState === 'absent' || attachmentsState === 'malformed') errors.push(`Attachment collection is ${attachmentsState}`);
  if (bibliographicState === 'malformed') errors.push('Bibliographic metadata is malformed');
  const bibliographic = rawInput.bibliographic && typeof rawInput.bibliographic === 'object' && !Array.isArray(rawInput.bibliographic)
    && bibliographicState !== 'malformed'
    ? rawInput.bibliographic as Record<string, unknown>
    : {};
  return {
    identity: {
      citekey: textIdentity(rawIdentity.citekey, 'citekey'),
      uri: textIdentity(rawIdentity.uri, 'Zotero URI'),
      itemKey: textIdentity(rawIdentity.itemKey, 'item key'),
    },
    bibliographic,
    bibliographicState,
    importedNotes,
    attachmentsState,
    attachments,
    retrieval,
    errors: [...new Set(errors)],
  };
}

function scalarFrontmatter(raw: string, key: string): { value: string | null; malformed: boolean } {
  try {
    const document = parseDocument(raw, { uniqueKeys: true, version: '1.2' });
    if (document.errors.length || !isMap(document.contents)) return { value: null, malformed: true };
    const top = document.contents.items;
    if (top.some((pair) => isAlias(pair.key))) return { value: null, malformed: true };
    // A YAML 1.1 merge key is ambiguous for source identity even when an
    // explicit value later overrides the inherited value. Quoted "<<" stays
    // an ordinary string key and is not rejected.
    if (top.some((pair) => isScalar(pair.key) && (
      pair.key.tag === 'tag:yaml.org,2002:merge' || (pair.key.value === '<<' && pair.key.type === 'PLAIN')
    ))) return { value: null, malformed: true };
    const properties = top.filter((pair) => isScalar(pair.key) && pair.key.value === key);
    if (properties.length === 0) return { value: null, malformed: false };
    if (properties.length !== 1) return { value: null, malformed: true };
    const keyNode = properties[0].key;
    const value = properties[0].value;
    const ordinaryStringTag = (node: any) => node && (node.tag === undefined || node.tag === 'tag:yaml.org,2002:str');
    // A resolved JS string is insufficient evidence when an explicit custom
    // tag or an unresolved parser warning changes the identity node's meaning.
    if (!ordinaryStringTag(keyNode) || !ordinaryStringTag(value) || document.warnings.some((warning: any) =>
      warning?.node === keyNode || warning?.node === value
    )) return { value: null, malformed: true };
    if (isAlias(value) || !isScalar(value) || typeof value.value !== 'string' || value.value.length === 0) {
      return { value: null, malformed: true };
    }
    return { value: value.value, malformed: false };
  } catch (_error) {
    return { value: null, malformed: true };
  }
}

function structuralMarkdown(content: string): string {
  let fence: { character: string; length: number } | null = null;
  return content.split(/(?<=\n)/).map((line) => {
    const raw = line.replace(/\r?\n$/, '');
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence.character}{${fence.length},}\\s*$`).test(raw);
      if (close) fence = null;
      return line.replace(/[^\r\n]/g, ' ');
    }
    if (fenceMatch) {
      fence = { character: fenceMatch[1][0], length: fenceMatch[1].length };
      return line.replace(/[^\r\n]/g, ' ');
    }
    if (/^ {0,3}>/.test(raw)) return line.replace(/[^\r\n]/g, ' ');
    if (/^(?: {4}|\t)/.test(raw)) return line.replace(/[^\r\n]/g, ' ');
    return line;
  }).join('');
}

export function inspectNote(note: ExistingNote): NoteInspection {
  const content = note.content ?? '';
  const structural = structuralMarkdown(content);
  const frontmatter = content.match(FRONTMATTER);
  const citekey = frontmatter ? scalarFrontmatter(frontmatter[1], 'citekey') : { value: null, malformed: false };
  const uri = frontmatter ? scalarFrontmatter(frontmatter[1], 'URI') : { value: null, malformed: false };
  const headingMatches = [...structural.matchAll(/^## Highlights and Annotations\s*$/gm)];
  const bibliographicHeadings = [...structural.matchAll(/^## Bibliographic[ \t]*$/gm)].length;
  const importedNoteHeadings = [...structural.matchAll(/^### Imported Zotero Notes[ \t]*$/gm)].length;
  const importedCommentaryHeadings = [...structural.matchAll(/^### Operator Commentary[ \t]*$/gm)].length;
  const heading = headingMatches[0];
  const sectionStart = heading ? (heading.index ?? 0) + heading[0].length : 0;
  const followingHeading = heading ? /^## [^\n]*$/gm.exec(structural.slice(sectionStart)) : null;
  const sectionEnd = followingHeading ? sectionStart + (followingHeading.index ?? 0) : structural.length;
  const section = heading ? structural.slice(sectionStart, sectionEnd) : '';
  const lines = section.split(/\r?\n/);
  const sentinel = '<!-- JoelOS Zotero managed annotations: v1 -->';
  const begin = '%% begin annotations %%';
  const end = '%% end annotations %%';
  const sentinelPositions = lines.flatMap((line, index) => line === sentinel ? [index] : []);
  const beginPositions = lines.flatMap((line, index) => line === begin ? [index] : []);
  const endPositions = lines.flatMap((line, index) => line === end ? [index] : []);
  const sentinelLine = sentinelPositions[0] ?? -1;
  const beginLine = beginPositions[0] ?? -1;
  const ordered = headingMatches.length === 1 && sentinelPositions.length === 1 && beginPositions.length === 1 &&
    sentinelLine >= 0 && beginLine > sentinelLine && lines.slice(sentinelLine + 1, beginLine).every((line) => line.trim() === '');
  const parsedRegion = ordered ? parseManagedRegion(lines, beginLine + 1) : null;
  const managed = !!parsedRegion?.hasEnd;
  const managedMalformed = headingMatches.length > 1 || (!managed && (sentinelPositions.length > 0 || beginPositions.length > 0 || endPositions.length > 0)) ||
    (managed && (!ordered || parsedRegion.malformed));
  const annotations = parsedRegion?.annotations ?? new Map<string, string>();
  const importSessions = parsedRegion?.sessions ?? [];
  let annotationInsertionOffset: number | null = null;
  if (managed && parsedRegion && !parsedRegion.malformed && ordered) {
    let cursor = sectionStart;
    for (let line = 0; line < parsedRegion.endLine; line++) {
      const newline = content.indexOf('\n', cursor);
      if (newline < 0) { cursor = content.length; break; }
      cursor = newline + 1;
    }
    annotationInsertionOffset = cursor;
  }
  const importedBlock = structural.match(/^### Imported Zotero Notes[ \t]*\r?\n([\s\S]*?)(?=^### Operator Commentary[ \t]*$|^## [^\n]*$|(?![\s\S]))/m);
  const bibliography = structural.match(/^## Bibliographic[ \t]*\r?\n([\s\S]*?)(?=^#{2,3} [^\n]*$|(?![\s\S]))/m);
  return {
    path: note.path,
    citekey: citekey.value,
    uri: uri.value,
    malformedIdentity: citekey.malformed || uri.malformed,
    managed,
    managedMalformed: managedMalformed || (managed && (
      bibliographicHeadings !== 1 || importedNoteHeadings !== 1 || importedCommentaryHeadings !== 1 ||
      !ordered
    )),
    annotations,
    importSessions,
    importedNotes: importedBlock?.[1] ?? null,
    bibliography: bibliography?.[1] ?? null,
    annotationInsertionOffset,
  };
}

function parseManagedRegion(lines: string[], start: number): { hasEnd: boolean; endLine: number; malformed: boolean; annotations: Map<string, string>; sessions: string[] } {
  const annotations = new Map<string, string>();
  const sessions: string[] = [];
  const identity = /^<!-- Zotero annotation identity: ([^\n]+) -->$/;
  const session = /^<!-- JoelOS annotation session: ([^\n]+) -->$/;
  const timestampHeading = /^### (\d{4}-\d{2}-\d{2} — \d{2}:\d{2})$/;
  const anyRevision = /^<!-- JoelOS annotation source-revision:/;
  const sourceStart = '<!-- JoelOS annotation source:start -->';
  const sourceEnd = '<!-- JoelOS annotation source:end -->';
  const commentaryStart = '<!-- JoelOS operator commentary:start -->';
  const commentaryEnd = '<!-- JoelOS operator commentary:end -->';
  let malformed = false;
  let currentSessionPending = false;
  let currentSessionHasIdentity = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line === '%% end annotations %%') {
      if (currentSessionPending || (sessions.length > 0 && !currentSessionHasIdentity)) malformed = true;
      const trailing = lines.slice(i + 1);
      const reservedAfterEnd = trailing.some((candidate) =>
        candidate === '<!-- JoelOS Zotero managed annotations: v1 -->' ||
        candidate === '%% begin annotations %%' || candidate === '%% end annotations %%' ||
        /^<!-- Zotero annotation identity: [^\n]+ -->$/.test(candidate) ||
        /^<!-- JoelOS annotation session: [^\n]+ -->$/.test(candidate) ||
        candidate === sourceStart || candidate === sourceEnd ||
        candidate === commentaryStart || candidate === commentaryEnd ||
        anyRevision.test(candidate)
      );
      if (reservedAfterEnd) malformed = true;
      return { hasEnd: true, endLine: i, malformed, annotations, sessions };
    }
    if (!line.trim()) continue;
    const sessionMatch = session.exec(line);
    const headingMatch = timestampHeading.exec(line);
    const identityMatch = identity.exec(line);
    if (sessionMatch) {
      if (!sessionMatch[1] || currentSessionPending || (sessions.length > 0 && !currentSessionHasIdentity) || sessions.includes(sessionMatch[1])) malformed = true;
      sessions.push(sessionMatch[1]);
      currentSessionPending = true;
      currentSessionHasIdentity = false;
      continue;
    }
    if (headingMatch) {
      if (!currentSessionPending || !validSessionHeading(headingMatch[1])) malformed = true;
      currentSessionPending = false;
      continue;
    }
    if (identityMatch) {
      const id = identityMatch[1];
      if (!/^[A-Za-z0-9_-]+::[A-Za-z0-9_-]+$/.test(id) || id === 'UNRESOLVED' || annotations.has(id) || currentSessionPending) {
        malformed = true;
        continue;
      }
      currentSessionHasIdentity = true;
      let sourceTail = line.slice(identityMatch[0].length);
      let sourceLine = i;
      if (!sourceTail.trim()) {
        sourceLine++;
        sourceTail = lines[sourceLine] ?? '';
      }
      const startAt = sourceTail.indexOf(sourceStart);
      if (startAt < 0 || sourceTail.slice(0, startAt).trim()) { malformed = true; continue; }
      let sourceRemainder = sourceTail.slice(startAt + sourceStart.length);
      const sourceParts: string[] = [];
      let endAt = sourceRemainder.indexOf(sourceEnd);
      while (endAt < 0 && sourceLine + 1 < lines.length) {
        sourceParts.push(sourceRemainder);
        sourceLine++;
        sourceRemainder = lines[sourceLine];
        endAt = sourceRemainder.indexOf(sourceEnd);
      }
      if (endAt < 0) { malformed = true; continue; }
      sourceParts.push(sourceRemainder.slice(0, endAt));
      const body = sourceParts.join('\n');
      const tailAfterSource = sourceRemainder.slice(endAt + sourceEnd.length);
      if (tailAfterSource.trim()) malformed = true;
      if (body.includes(sourceStart) || body.includes(commentaryStart) || body.includes(commentaryEnd)) malformed = true;
      const revisionTokens = [...body.matchAll(/<!-- JoelOS annotation source-revision:/g)];
      const revisionValues = [...body.matchAll(/<!-- JoelOS annotation source-revision: zotero-source-v1:([a-f0-9]{64}) -->/g)];
      if (revisionTokens.length > 1 || (revisionTokens.length === 1 && revisionValues.length !== 1)) malformed = true;
      const revisionValue = revisionValues.length === 1 ? revisionValues[0][1] : '';
      let commentaryLine = sourceLine;
      let commentaryText = tailAfterSource;
      while (!commentaryText.trim() && commentaryLine + 1 < lines.length) commentaryText = lines[++commentaryLine];
      const commentaryAt = commentaryText.indexOf(commentaryStart);
      if (commentaryAt < 0 || commentaryText.slice(0, commentaryAt).trim()) { malformed = true; i = Math.max(i, sourceLine); continue; }
      let commentaryBody = commentaryText.slice(commentaryAt + commentaryStart.length);
      let commentaryEndAt = commentaryBody.indexOf(commentaryEnd);
      while (commentaryEndAt < 0 && commentaryLine + 1 < lines.length) {
        commentaryLine++;
        commentaryBody += `\n${lines[commentaryLine]}`;
        commentaryEndAt = commentaryBody.indexOf(commentaryEnd);
      }
      if (commentaryEndAt < 0 || commentaryBody.slice(commentaryEndAt + commentaryEnd.length).trim()) malformed = true;
      if (commentaryBody.includes(commentaryStart) || commentaryBody.indexOf(commentaryEnd) !== commentaryEndAt) malformed = true;
      if (annotations.has(id)) malformed = true;
      annotations.set(id, revisionValue);
      i = commentaryLine;
      continue;
    }
    if (line === sourceEnd || line === sourceStart || line === commentaryStart || line === commentaryEnd || anyRevision.test(line)) malformed = true;
    malformed = true;
  }
  return { hasEnd: false, endLine: lines.length, malformed: true, annotations, sessions };
}

function validSessionHeading(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2}) — (\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60;
}

export function resolveIdentity(source: NormalizedSource, notes: ExistingNote[]) {
  const indexed = notes.filter((note) => note.kind === 'file').map(inspectNote);
  const keyed = source.identity.citekey
    ? indexed.filter((note) => note.citekey === source.identity.citekey)
    : [];
  const uried = source.identity.uri
    ? indexed.filter((note) => note.uri === source.identity.uri)
    : [];
  const malformed = indexed.filter((note) => note.malformedIdentity);
  const conflicts: string[] = [];
  if (malformed.length) conflicts.push(`Malformed identity metadata in: ${malformed.map((note) => note.path).join(', ')}`);
  if (keyed.length > 1) conflicts.push(`Duplicate citekey matches: ${keyed.map((note) => note.path).join(', ')}`);
  if (uried.length > 1) conflicts.push(`Duplicate Zotero URI matches: ${uried.map((note) => note.path).join(', ')}`);
  if (keyed.length && uried.length && keyed[0] !== uried[0]) conflicts.push('Citekey and Zotero URI identify different notes');
  const found = keyed[0] ?? uried[0] ?? null;
  if (found && source.identity.uri && found.uri && found.uri !== source.identity.uri) conflicts.push(`Citekey and Zotero URI identify different notes`);
  if (found && source.identity.citekey && found.citekey && found.citekey !== source.identity.citekey) conflicts.push(`Citekey and Zotero URI identify different notes`);
  if (found && (!source.identity.citekey || !source.identity.uri)) {
    conflicts.push('Existing-note reconciliation requires both source identifiers');
  }
  if (found && (!found.citekey || !found.uri)) conflicts.push(`Partial identity on potential match: ${found.path}`);
  const aliases = indexed.filter((note) => note.path !== found?.path && (
    (source.identity.citekey && note.citekey === source.identity.citekey) ||
    (source.identity.uri && note.uri === source.identity.uri)
  ));
  if (aliases.length) conflicts.push(`Potential historical or unmanaged duplicate: ${aliases.map((note) => note.path).join(', ')}`);
  return { note: found, conflicts, indexed };
}

export function validateDestination(root: string, rendered: string): { path: string | null; error: string | null } {
  const value = rendered;
  const invalidComponent = (part: string) => /[<>:"|?*]/.test(part) || [...part].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
  const normalizedRoot = root.replace(/\/+$/, '');
  if (normalizedRoot.startsWith('/') || /^[A-Za-z]:/.test(normalizedRoot) || normalizedRoot.includes('\\') || (normalizedRoot !== '' && normalizedRoot.split('/').some((part) => !part || part === '..' || part === '.' || invalidComponent(part)))) return { path: null, error: 'Configured repository root must be vault-relative and traversal-free' };
  if (!value || value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.startsWith('//')) return { path: null, error: 'Destination must be a non-empty relative path' };
  if (value.includes('\\')) return { path: null, error: 'Destination contains an ambiguous backslash separator' };
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || invalidComponent(part))) return { path: null, error: 'Destination contains an unsafe or invalid path component' };
  if (parts.some((part) => /[\\/]/.test(part))) return { path: null, error: 'Destination metadata introduced an ambiguous separator' };
  const path = parts.join('/').replace(/\.md$/i, '') + '.md';
  return { path: [normalizedRoot, path].filter(Boolean).join('/'), error: null };
}

function normalizeRepositoryObservation(input: unknown): RepositorySnapshot {
  const errors: string[] = [];
  const unavailable: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { root: '', entries: [], observation: { complete: false, errors: ['Repository observation is malformed'], unavailable: [] }, symlinkSafety: 'unverified' };
  }
  const raw = input as Record<string, unknown>;
  const root = typeof raw.root === 'string' ? raw.root.replace(/\/+$/, '') : '';
  if (typeof raw.root !== 'string' || raw.root.startsWith('/') || /^[A-Za-z]:/.test(raw.root) || raw.root.includes('\\') || root.split('/').some((part) => part === '.' || part === '..' || !part)) errors.push('Repository root is malformed');
  const observation = raw.observation && typeof raw.observation === 'object' ? raw.observation as Record<string, unknown> : {};
  if (observation.complete !== true && observation.complete !== false) errors.push('Repository completeness state is malformed');
  if (Array.isArray(observation.errors)) {
    if (observation.errors.some((entry) => typeof entry !== 'string')) errors.push('Repository error list contains malformed entries');
    errors.push(...observation.errors.filter((entry): entry is string => typeof entry === 'string'));
  }
  else if (observation.errors !== undefined) errors.push('Repository error list is malformed');
  if (Array.isArray(observation.unavailable)) {
    if (observation.unavailable.some((entry) => typeof entry !== 'string')) errors.push('Repository unavailable list contains malformed entries');
    unavailable.push(...observation.unavailable.filter((entry): entry is string => typeof entry === 'string'));
  }
  else if (observation.unavailable !== undefined) errors.push('Repository unavailable list is malformed');
  if (!Array.isArray(raw.entries)) errors.push('Repository inventory is malformed');
  const entries: ExistingNote[] = [];
  for (const entry of (Array.isArray(raw.entries) ? raw.entries : []) as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { errors.push('Repository inventory contains a malformed entry with indeterminate scope'); continue; }
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.path !== 'string' || (candidate.kind !== 'file' && candidate.kind !== 'directory')) { errors.push('Repository inventory contains a malformed entry with indeterminate scope'); continue; }
    const path = candidate.path;
    const safe = !!path && !path.startsWith('/') && !/^[A-Za-z]:/.test(path) && !path.includes('\\') && path.split('/').every((part) => !!part && part !== '.' && part !== '..' && !/[<>:"|?*]/.test(part) && ![...part].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127));
    if (!safe) {
      if (!root || path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)) errors.push(`Unsafe repository path: ${path}`);
      else errors.push('Repository inventory contains an entry with indeterminate scope');
      continue;
    }
    if (root && path !== root && !path.startsWith(`${root}/`)) continue;
    if (candidate.kind === 'file' && path.toLowerCase().endsWith('.md') && typeof candidate.content !== 'string') {
      unavailable.push(`Markdown content unavailable: ${path}`);
      entries.push({ path, kind: 'file' });
      continue;
    }
    if (candidate.content !== undefined && typeof candidate.content !== 'string') { errors.push(`Malformed Markdown content: ${path}`); continue; }
    entries.push({ path, kind: candidate.kind, ...(typeof candidate.content === 'string' ? { content: candidate.content } : {}) });
  }
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = entry.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) errors.push(`Repository inventory contains a path collision: ${entry.path}`);
    seen.add(key);
  }
  return {
    root,
    entries,
    observation: { complete: observation.complete === true && errors.length === 0 && unavailable.length === 0, errors: [...new Set(errors)], unavailable: [...new Set(unavailable)] },
    symlinkSafety: raw.symlinkSafety === 'verified' ? 'verified' : 'unverified',
  };
}

export function findBatchDestinationCollisions(paths: Array<string | null>): string[] {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    if (!path) continue;
    const canonical = path.normalize('NFC').toLowerCase();
    groups.set(canonical, [...(groups.get(canonical) ?? []), path]);
  }
  const colliding = [...groups.values()].filter((group) => group.length > 1).flat();
  const canonicalPaths = paths.filter((path): path is string => !!path).map((path) => ({ path, canonical: path.normalize('NFC').toLowerCase() }));
  for (const left of canonicalPaths) for (const right of canonicalPaths) if (left.path !== right.path && (left.canonical.startsWith(`${right.canonical}/`) || right.canonical.startsWith(`${left.canonical}/`))) colliding.push(left.path, right.path);
  return [...new Set(colliding)].sort();
}

function annotationId(annotation: SourceAnnotation): string | null {
  if (typeof annotation.attachmentKey !== 'string' || !annotation.attachmentKey || typeof annotation.id !== 'string' || !annotation.id) return null;
  if (annotation.attachmentKey.includes('::') || annotation.id.includes('::')) return null;
  return `${annotation.attachmentKey}::${annotation.id}`;
}

function validateAssetDestination(value: string): { path: string | null; error: string | null } {
  const checked = validateDestination('', value.replace(/\.md$/i, ''));
  if (!checked.path) return checked;
  const path = checked.path.replace(/\.md$/i, '');
  if (!path.startsWith('998-Media/')) return { path: null, error: 'Asset destination must remain under 998-Media' };
  return { path, error: null };
}

function assetObservationError(
  observation: { complete: boolean; errors: string[]; unavailable: string[]; entries: ExistingNote[] } | undefined,
  bytes: Record<string, Uint8Array> | undefined
): string | null {
  if (!observation || observation.complete !== true || !Array.isArray(observation.entries) || !Array.isArray(observation.errors) || observation.errors.length || !Array.isArray(observation.unavailable) || observation.unavailable.length) return 'Permanent asset discovery is incomplete or unavailable';
  const entryPaths = new Map<string, ExistingNote['kind']>();
  for (const entry of observation.entries as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'Asset inventory contains a malformed record';
    const record = entry as ExistingNote;
    if (typeof record.path !== 'string' || (record.kind !== 'file' && record.kind !== 'directory')) return 'Asset inventory contains a malformed record';
    if (record.path !== '998-Media' && !validateAssetDestination(record.path).path) return `Unsafe asset inventory path: ${record.path}`;
    const canonicalPath = record.path.normalize('NFC').toLowerCase();
    if (entryPaths.has(canonicalPath)) return `Asset inventory contains a path collision: ${record.path}`;
    entryPaths.set(canonicalPath, record.kind);
  }
  const supplied = bytes ?? {};
  for (const [path, value] of Object.entries(supplied)) {
    if (!(value instanceof Uint8Array) || entryPaths.get(path.normalize('NFC').toLowerCase()) !== 'file') return `Asset byte observation does not match an inventoried file: ${path}`;
  }
  for (const [path, kind] of entryPaths) if (kind === 'file' && !Object.keys(supplied).some((candidate) => candidate.normalize('NFC').toLowerCase() === path)) return `Asset bytes are unavailable for inventoried file: ${path}`;
  return null;
}

export function planImport(args: {
  source: NormalizedSource;
  repository: RepositorySnapshot;
  renderedDestination: string | null;
  now: string;
  existingAssetPaths?: Record<string, Uint8Array>;
  assetObservation?: { complete: boolean; errors: string[]; unavailable: string[]; entries: ExistingNote[] };
}): ReconciliationPlan {
  const source = normalizeSource(args.source);
  const repository = normalizeRepositoryObservation(args.repository);
  const identity = resolveIdentity(source, repository.entries);
  const conflicts = [...source.errors, ...identity.conflicts];
  if (!repository.observation.complete) conflicts.push('Repository discovery is incomplete; identity absence cannot authorize creation');
  conflicts.push(...repository.observation.errors, ...repository.observation.unavailable);
  if (!source.identity.citekey || !source.identity.uri) conflicts.push('Both exact source identifiers (citekey and Zotero URI) are required');
  const existing = identity.note ? repository.entries.find((entry) => entry.path === identity.note?.path) : undefined;
  if (existing && !identity.note?.managed) conflicts.push(`Existing note lacks the managed annotation contract: ${existing.path}`);
  if (identity.note?.managedMalformed) conflicts.push(`Managed annotation structure is malformed: ${identity.note.path}`);
  const existingAnnotations = identity.note?.annotations ?? new Map<string, string>();
  const sourceAnnotations = new Map<string, SourceAnnotation>();
  const invalid: AnnotationChange[] = [];
  for (const attachment of source.attachments) {
    for (const annotation of attachment.annotations) {
      const id = annotation.attachmentKey === attachment.key ? annotationId(annotation) : null;
      if (!id || sourceAnnotations.has(id)) {
        invalid.push({ identity: id ?? 'unresolved', current: annotation, reason: !id ? 'Missing stable attachmentKey::annotationId' : 'Duplicate source annotation identity' });
      } else sourceAnnotations.set(id, annotation);
    }
  }
  const added: AnnotationChange[] = [];
  const unchanged: AnnotationChange[] = [];
  const changed: AnnotationChange[] = [];
  const deleted: AnnotationChange[] = [];
  const indeterminate: AnnotationChange[] = [];
  for (const [id, annotation] of sourceAnnotations) {
    const old = existingAnnotations.get(id);
    if (old === undefined) {
      if (source.retrieval === 'complete' && source.attachments.every((a) => a.retrieval === 'complete')) added.push({ identity: id, current: annotation });
      else indeterminate.push({ identity: id, current: annotation, reason: 'Retrieval incomplete; absence cannot be established' });
    } else if (!old) {
      indeterminate.push({ identity: id, current: annotation, existing: old, reason: 'No trustworthy historical source revision fingerprint; existing annotation identity is retained' });
    } else if (old === sourceRevisionFingerprint(annotation)) unchanged.push({ identity: id, current: annotation, existing: old });
    else if (source.retrieval !== 'complete' || source.attachments.some((attachment) => attachment.retrieval !== 'complete')) {
      indeterminate.push({ identity: id, current: annotation, existing: old, reason: 'Retrieval incomplete; annotation change cannot be determined' });
    } else changed.push({ identity: id, current: annotation, existing: old, reason: 'Source annotation content changed; existing note content will be preserved' });
  }
  for (const [id, old] of existingAnnotations) {
    if (!sourceAnnotations.has(id)) {
      if (source.retrieval === 'complete' && source.attachments.length > 0 && source.attachments.every((a) => a.retrieval === 'complete')) deleted.push({ identity: id, existing: old, reason: 'Source annotation was not retrieved; existing note content will be preserved' });
      else indeterminate.push({ identity: id, existing: old, reason: 'Retrieval incomplete; deletion cannot be determined' });
    }
  }
  if (invalid.length) conflicts.push('One or more source annotations have duplicate or missing stable identifiers');
  const differences: string[] = [];
  if (identity.note && existing) {
    const fm = (existing.content ?? '').match(FRONTMATTER)?.[1] ?? '';
    const title = scalarFrontmatter(fm, 'title').value;
    if (typeof source.bibliographic.title === 'string' && title !== source.bibliographic.title) differences.push('title');
    if (typeof source.bibliographic.bibliography === 'string' && identity.note.bibliography !== source.bibliographic.bibliography) differences.push('Bibliographic');
    if ((source.importedNotes.state === 'present' || source.importedNotes.state === 'empty') && identity.note.importedNotes !== (source.importedNotes.value ?? '')) differences.push('Imported Zotero Notes');
  }
  const assets: ReconciliationPlan['assets'] = [];
  const proposedAnnotationIds = new Set(added.map((entry) => entry.identity));
  for (const [id, annotation] of sourceAnnotations) {
    if (!annotation.asset || !proposedAnnotationIds.has(id)) continue;
    if (!annotation.asset.bytes) {
      assets.push({ identity: id, destination: null, permanentLink: null, operation: 'missing', digest: null });
      conflicts.push(`Annotation asset source is missing or unreadable: ${id}`);
      continue;
    }
    const digest = createHash('sha256').update(annotation.asset.bytes).digest('hex');
    const inventoryError = assetObservationError(args.assetObservation, args.existingAssetPaths);
    if (inventoryError) {
      assets.push({ identity: id, destination: null, permanentLink: null, operation: 'conflict', digest });
      conflicts.push(inventoryError);
      continue;
    }
    const equivalent = Object.entries(args.existingAssetPaths ?? {}).find(([path, bytes]) => args.assetObservation?.entries.some((entry) => entry.path === path && entry.kind === 'file') === true && bytes.length === annotation.asset?.bytes?.length && bytes.every((byte, index) => byte === annotation.asset?.bytes?.[index]));
    const proposed = `998-Media/Zotero/${annotation.attachmentKey}/${annotation.id}${annotation.asset.mimeType === 'image/png' ? '.png' : annotation.asset.mimeType === 'image/jpeg' ? '.jpg' : ''}`;
    const validated = validateAssetDestination(proposed);
    const reusedValidation = equivalent ? validateAssetDestination(equivalent[0]) : null;
    if ((!equivalent && !validated.path) || (equivalent && !reusedValidation?.path)) {
      assets.push({ identity: id, destination: null, permanentLink: null, operation: 'conflict', digest });
      conflicts.push(`Invalid permanent asset destination for ${id}: ${validated.error}`);
      continue;
    }
    const destination = equivalent ? reusedValidation?.path ?? null : validated.path;
    assets.push({ identity: id, destination, permanentLink: destination ? `![[${destination}]]` : null, operation: equivalent ? 'reuse' : 'create', digest });
  }
  const prospective = args.renderedDestination
    ? validateDestination('', args.renderedDestination)
    : { path: null, error: null };
  let destination = identity.note?.path ?? prospective.path;
  if (!identity.note && args.renderedDestination && prospective.error) conflicts.push(`Invalid rendered destination: ${prospective.error}`);
  if (!identity.note && prospective.path && repository.root && prospective.path !== repository.root && !prospective.path.startsWith(`${repository.root}/`)) {
    conflicts.push('Rendered destination falls outside the configured repository root');
    destination = null;
  }
  if (!destination) conflicts.push('No safe destination is available');
  if (added.length && !Number.isFinite(Date.parse(args.now))) conflicts.push('Explicit import session time is invalid');
  if (!identity.note && destination) {
    const collision = repository.entries.find((entry) => {
      const path = entry.path.normalize('NFC').toLowerCase();
      const target = destination?.normalize('NFC').toLowerCase() ?? '';
      return path === target || (entry.kind === 'file' && target.startsWith(`${path}/`));
    });
    if (collision) conflicts.push(`Destination collides with existing ${collision.kind}: ${collision.path}`);
  }
  for (const asset of assets) {
    if (asset.operation !== 'create' || !asset.destination) continue;
    const target = asset.destination.normalize('NFC').toLowerCase();
    const conflict = [...repository.entries, ...(args.assetObservation?.entries ?? [])].find((entry) => {
      const path = entry.path.normalize('NFC').toLowerCase();
      return path === target || (entry.kind === 'file' && target.startsWith(`${path}/`)) || (entry.kind === 'directory' && path.startsWith(`${target}/`));
    });
    if (conflict) {
      asset.operation = 'conflict';
      conflicts.push(`Asset destination collides with existing ${conflict.kind}: ${conflict.path}`);
    }
  }
  const requiredDirectories = [...new Set([
    ...(destination ? [destination.split('/').slice(0, -1).join('/')] : []),
    ...assets.filter((asset) => asset.operation === 'create' && asset.destination).map((asset) => (asset.destination as string).split('/').slice(0, -1).join('/')),
  ].filter(Boolean))].sort();
  const onlyLegacyRevisionUnknown = indeterminate.every((item) => item.reason?.startsWith('No trustworthy historical source revision fingerprint'));
  const executable = conflicts.length === 0 && (indeterminate.length === 0 || onlyLegacyRevisionUnknown) && source.retrieval === 'complete' && repository.observation.complete;
  const action = !executable ? 'refuse' : identity.note ? (added.length ? 'append' : 'noop') : 'create';
  if (!executable) for (const asset of assets) if (asset.operation !== 'missing') asset.operation = 'conflict';
  const sourceDigest = sourceObservationDigest(source);
  const repositoryDigest = repositoryObservationDigest(repository.entries);
  const assetDigest = assetObservationDigest(args.assetObservation?.entries ?? [], args.existingAssetPaths ?? {});
  const preconditions: ExecutionPrecondition[] = [];
  if (executable) {
    preconditions.push({ kind: 'repository-complete', root: repository.root, sha256: repositoryDigest }, { kind: 'source-revision', citekey: source.identity.citekey ?? '', uri: source.identity.uri ?? '', sha256: sourceDigest });
    if (assets.length) preconditions.push({ kind: 'asset-repository-complete', root: '998-Media', sha256: assetDigest });
    if (identity.note && existing?.content !== undefined) preconditions.push({ kind: 'note-identity-and-digest', path: existing.path, citekey: source.identity.citekey ?? '', uri: source.identity.uri ?? '', sha256: createHash('sha256').update(existing.content).digest('hex') });
    else if (destination) preconditions.push({ kind: 'destination-absent', path: destination });
    for (const asset of assets) if (asset.destination) preconditions.push(asset.operation === 'reuse' ? { kind: 'asset-digest', path: asset.destination, sha256: asset.digest ?? '' } : { kind: 'asset-absent', path: asset.destination });
    for (const path of [destination, ...assets.map((asset) => asset.destination)].filter((path): path is string => !!path)) preconditions.push({ kind: 'contained-path', path, root: path.startsWith('998-Media/') ? '998-Media' : repository.root, symlinkCheckRequired: true });
    for (const directory of requiredDirectories) {
      const observed = directory.startsWith('998-Media/') ? args.assetObservation?.entries ?? [] : repository.entries;
      preconditions.push({ kind: 'directory-state', path: directory, root: directory.startsWith('998-Media/') ? '998-Media' : repository.root, state: observed.some((entry) => entry.path === directory && entry.kind === 'directory') ? 'existing-directory' : 'absent' });
    }
    preconditions.push({ kind: 'batch-collision-free', paths: [destination, ...assets.map((asset) => asset.destination)].filter((path): path is string => !!path) });
  }
  const summary = {
    source: source.identity,
    existingNote: identity.note?.path ?? null,
    annotations: { added, unchanged, changed, deleted, invalid, indeterminate },
    differences,
    assets,
    requiredDirectories,
    conflicts,
  };
  if (action === 'refuse' || !destination) return { ...summary, action: 'refuse', executable: false, destination: null };
  if (action === 'noop') return {
    ...summary,
    action: 'noop',
    executable: true as const,
    destination,
    preconditions,
    sessionTime: null,
    operations: { note: 'none', assets: [], session: null },
  };
  const proposedAssets = assets.filter((asset) => asset.destination && (asset.operation === 'create' || asset.operation === 'reuse')).map((asset) => ({
    path: asset.destination as string,
    digest: asset.digest ?? '',
    operation: asset.operation as 'create' | 'reuse',
  }));
  const mutation = {
    ...summary,
    executable: true as const,
    destination,
    preconditions,
    sessionTime: added.length > 0 ? args.now : null,
  };
  if (action === 'create') return { ...mutation, action: 'create', operations: { note: 'create', assets: proposedAssets, session: added.length > 0 ? args.now : null } };
  return { ...mutation, action: 'append', operations: { note: 'append', assets: proposedAssets, session: added.length > 0 ? args.now : null } };
}

export function planBatch(items: Parameters<typeof planImport>[0][]): ReconciliationPlan[] {
  const plans = items.map(planImport);
  const duplicate = new Set<number>();
  const reasons = new Map<number, string[]>();
  const addConflict = (left: number, right: number, reason: string) => {
    duplicate.add(left); duplicate.add(right);
    reasons.set(left, [...(reasons.get(left) ?? []), reason]);
    reasons.set(right, [...(reasons.get(right) ?? []), reason]);
  };
  for (let left = 0; left < plans.length; left++) for (let right = left + 1; right < plans.length; right++) {
    const a = plans[left]; const b = plans[right];
    const citekeyMatch = !!a.source.citekey && a.source.citekey === b.source.citekey;
    const uriMatch = !!a.source.uri && a.source.uri === b.source.uri;
    const sameTarget = !!a.destination && !!b.destination && a.destination.normalize('NFC').toLowerCase() === b.destination.normalize('NFC').toLowerCase();
    if (citekeyMatch || uriMatch || sameTarget) addConflict(left, right, 'Same-batch source identity or literature-note target is not unique');
  }
  const targets = plans.flatMap((plan) => [plan.destination, ...plan.assets.map((asset) => asset.destination)]);
  const pathCollisions = new Set(findBatchDestinationCollisions(targets));
  return plans.map((plan, index) => {
    const colliding = [plan.destination, ...plan.assets.map((asset) => asset.destination)].filter((path): path is string => !!path && pathCollisions.has(path));
    if (duplicate.has(index) || colliding.length) {
      const summary = {
        source: plan.source,
        existingNote: plan.existingNote,
        annotations: plan.annotations,
        differences: plan.differences,
        assets: plan.assets,
        requiredDirectories: plan.requiredDirectories,
      };
      return {
        ...summary,
        action: 'refuse',
        executable: false,
        destination: null,
        assets: plan.assets.map((asset) => ({ ...asset, operation: asset.operation === 'missing' ? 'missing' as const : 'conflict' as const })),
        conflicts: [...plan.conflicts, ...(reasons.get(index) ?? []), ...colliding.map((path) => `Same-batch destination or asset collision: ${path}`)],
      };
    }
    if (plan.action !== 'refuse') {
      return { ...plan, preconditions: plan.preconditions.map((condition) => condition.kind === 'batch-collision-free' ? { ...condition, paths: targets.filter((path): path is string => !!path) } : condition) };
    }
    return plan;
  });
}
