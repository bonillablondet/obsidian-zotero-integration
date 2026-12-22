import { copyFileSync, existsSync, mkdirSync } from 'fs';
import { Notice, TFile, htmlToMarkdown, moment, normalizePath } from 'obsidian';
import path from 'path';

import { doesEXEExist, getVaultRoot } from '../helpers';
import {
  DatabaseWithPort,
  ExportToMarkdownParams,
  RenderCiteTemplateParams,
  ZoteroConnectorSettings,
} from '../types';
import { applyBasicTemplates } from './basicTemplates/applyBasicTemplates';
import { CiteKey, getCiteKeyFromAny, getCiteKeys } from './cayw';
import { processZoteroAnnotationNotes } from './exportNotes';
import { extractAnnotations } from './extractAnnotations';
import {
  getColorCategory,
  getLocalURI,
  mkMDDir,
  sanitizeFilePath,
} from './helpers';
import {
  getAttachmentsFromCiteKey,
  getBibFromCiteKey,
  getCollectionFromCiteKey,
  getIssueDateFromCiteKey,
  getItemJSONFromCiteKeys,
  getItemJSONFromRelations,
} from './jsonRPC';
import { PersistExtension, renderTemplate } from './template.env';
import {
  appendExportDate,
  getExistingAnnotations,
  getLastExport,
  getTemplates,
  removeStartingSlash,
  wrapAnnotationTemplate,
} from './template.helpers';

async function processNote(
  citeKey: CiteKey,
  note: any,
  importDate: moment.Moment,
  database: DatabaseWithPort,
  cslStyle: string | undefined,
  activePath: Set<string>,
  canExpandRelations: boolean,
  parentIdentityKnown: boolean
) {
  if (note.note) {
    note.note = htmlToMarkdown(
      await processZoteroAnnotationNotes(citeKey.key, note.note, {})
    );
  }
  if (note.dateAdded) {
    note.dateAdded = moment(note.dateAdded);
  }
  if (note.dateModified) {
    note.dateModified = moment(note.dateModified);
  }
  note.desktopURI = getLocalURI('select', note.uri);
  const relationURIs = normalizeRelationURIs(note);
  const identityAliases = getItemIdentityAliases(note);
  const alreadyActive = identityAliases.some((identity) =>
    activePath.has(identity)
  );

  if (!canExpandRelations || !identityAliases.length || alreadyActive) {
    if (
      relationURIs.length &&
      (!parentIdentityKnown || !identityAliases.length)
    ) {
      console.warn(
        'Zotero Integration: relationship expansion skipped because item identity is unavailable or ambiguous',
        note.uri
      );
    }
    return;
  }

  identityAliases.forEach((identity) => activePath.add(identity));
  try {
    note.relations = await getRelations(
      note,
      citeKey.library,
      importDate,
      database,
      cslStyle,
      activePath
    );
  } finally {
    identityAliases.forEach((identity) => activePath.delete(identity));
  }
}

function processAttachment(attachment: any) {
  if (attachment.dateAdded) {
    attachment.dateAdded = moment(attachment.dateAdded);
  }

  if (attachment.dateModified) {
    attachment.dateModified = moment(attachment.dateModified);
  }

  if (attachment.uri) {
    attachment.itemKey = attachment.uri.split('/').pop();
    attachment.desktopURI =
      attachment.select || getLocalURI('select', attachment.uri);

    if (attachment.path?.endsWith('.pdf')) {
      attachment.pdfURI = getLocalURI('open-pdf', attachment.uri);
    }
  }
}

function processAnnotation(
  annotation: any,
  attachment: any,
  imageRelativePath: any
) {
  annotation.date = moment(annotation.date);
  annotation.attachment = attachment;
  annotation.source = 'pdf';

  if (annotation.imagePath) {
    annotation.imageBaseName = path.basename(annotation.imagePath);
    annotation.imageExtension = path.extname(annotation.imagePath).slice(1);
    annotation.imageRelativePath = normalizePath(
      path.join(imageRelativePath, annotation.imageBaseName)
    );
  }

  if (attachment.path?.endsWith('.pdf')) {
    annotation.desktopURI = getLocalURI('open-pdf', attachment.uri, {
      page: annotation.pageLabel,
    });
  }
}

function convertNativeAnnotation(
  annotation: any,
  attachment: any,
  imageOutputPath: string,
  imageRelativePath: string,
  imageBaseName: string,
  copy: boolean = false
) {
  const annot: Record<string, any> = {
    date: moment(annotation.dateModified),
    attachment,
    id: annotation.key,
    type: annotation.annotationType,
    color: annotation.annotationColor,
    colorCategory: getColorCategory(annotation.annotationColor),
    source: 'zotero',
  };

  if (attachment.path?.endsWith('.pdf')) {
    annot.pageLabel = annotation.annotationPageLabel;
    annot.desktopURI = getLocalURI('open-pdf', attachment.uri, {
      page: annotation.annotationPageLabel,
      annotation: annotation.key,
    });
  }

  if (annotation.annotationPosition) {
    if (annotation.annotationPosition.pageIndex) {
      annot.page = annotation.annotationPosition.pageIndex + 1;
    }

    if (annotation.annotationPosition.rects) {
      annot.x = annotation.annotationPosition.rects[0][0];
      annot.y = annotation.annotationPosition.rects[0][1];
    }
  }

  if (annotation.annotationText) {
    annot.annotatedText = annotation.annotationText;
  }

  if (annotation.annotationComment) {
    annot.comment = annotation.annotationComment;
  }

  if (annotation.annotationImagePath) {
    const parsed = path.parse(annotation.annotationImagePath);

    annot.imageBaseName = `${imageBaseName}-${annot.page}-x${Math.round(
      annot.x
    )}-y${Math.round(annot.y)}${parsed.ext}`;
    annot.imageRelativePath = normalizePath(
      path.join(imageRelativePath, annot.imageBaseName)
    );
    annot.imageExtension = parsed.ext.slice(1);

    const imagePath = path.join(imageOutputPath, annot.imageBaseName);

    if (copy) {
      if (!existsSync(imageOutputPath)) {
        mkdirSync(imageOutputPath, { recursive: true });
      }

      let input = path.join(parsed.dir, `${annotation.key}${parsed.ext}`);
      try {
        if (!existsSync(input)) {
          const origInput = input;
          input = annotation.annotationImagePath;
          if (!existsSync(input)) {
            throw new Error('Cannot find annotation image: ' + origInput);
          }
        }

        copyFileSync(input, imagePath);
      } catch (e) {
        new Notice(
          'Error: unable to copy annotation image from Zotero into your vault',
          7000
        );
        console.error(e);
      }
    }

    annot.imagePath = imagePath;
  }

  if (annotation.tags?.length) {
    annot.tags = annotation.tags;
    annot.allTags = annotation.tags.map((t: any) => t.tag).join(', ');
    annot.hashTags = annotation.tags
      .map((t: any) => `#${t.tag.replace(/\s+/g, '-')}`)
      .join(', ');
  }

  return annot;
}

function concatAnnotations(annots: Array<Record<string, any>>) {
  const output: Array<Record<string, any>> = [];
  const re = /^\+\s*/;

  annots.forEach((a) => {
    if (typeof a.comment === 'string' && re.test(a.comment)) {
      a.comment = a.comment.replace(re, '');

      const last = output[output.length - 1];

      if (last) {
        last.annotatedText = last.annotatedText
          ? last.annotatedText + '...' + a.annotatedText
          : a.annotatedText;
        last.comment = last.comment
          ? last.comment + '...' + a.comment
          : a.comment;

        return;
      }
    }

    output.push(a);
  });

  return output;
}

/**
 * Return normalized, library-safe identities for an item. When both forms are
 * present, both aliases are tracked so a URI-only representation and a
 * composite representation of the same record can still meet on the path.
 */
function parseZoteroItemURI(rawURI: unknown) {
  if (typeof rawURI !== 'string' || !rawURI.trim()) return null;
  try {
    const uri = new URL(rawURI.trim());
    const segments = uri.pathname.split('/').filter(Boolean);
    const isZoteroHost =
      uri.hostname.toLowerCase() === 'zotero.org' ||
      uri.hostname.toLowerCase() === 'www.zotero.org';
    const hasItemPath =
      segments.length === 4 &&
      (segments[0] === 'users' || segments[0] === 'groups') &&
      segments[1].length > 0 &&
      segments[2] === 'items' &&
      segments[3].length > 0;

    if (isZoteroHost && hasItemPath && !uri.search && !uri.hash) {
      return {
        alias: `uri:zotero.org${uri.pathname.replace(/\/$/, '')}`,
        itemKey: segments[3],
        libraryURI: `${segments[0]}/${segments[1]}`,
      };
    }
  } catch {
    // A malformed or non-Zotero URI cannot be used as a stable identity.
  }
  return null;
}

function getItemIdentityAliases(
  item: any,
  fallbackLibraryID?: number,
  relationURIHint?: string
): string[] {
  if (!item) return [];

  const aliases = new Set<string>();
  const itemURI = parseZoteroItemURI(item.uri);
  const hintedURI = parseZoteroItemURI(relationURIHint);
  if (
    (item.uri !== undefined && item.uri !== null && !itemURI) ||
    (relationURIHint !== undefined && relationURIHint !== null && !hintedURI)
  ) {
    return [];
  }
  const uriIdentity = itemURI ?? hintedURI;
  if (uriIdentity) aliases.add(uriIdentity.alias);

  const itemKeyField =
    typeof item.itemKey === 'string' ? item.itemKey.trim() : '';
  const uriItemKey = uriIdentity?.itemKey;
  const itemKey = itemKeyField || uriItemKey || '';
  const ownLibraryID = item.libraryID;
  if (
    ownLibraryID !== undefined &&
    (typeof ownLibraryID !== 'number' ||
      !Number.isSafeInteger(ownLibraryID) ||
      ownLibraryID <= 0 ||
      (fallbackLibraryID !== undefined && ownLibraryID !== fallbackLibraryID))
  ) {
    return [];
  }
  const libraryID =
    typeof ownLibraryID === 'number' && Number.isSafeInteger(ownLibraryID)
      ? ownLibraryID
      : fallbackLibraryID;
  const validLibraryID = Number.isSafeInteger(libraryID) && libraryID > 0;

  if (
    (uriItemKey && itemKeyField && uriItemKey !== itemKeyField) ||
    (itemURI && hintedURI && itemURI.alias !== hintedURI.alias)
  ) {
    // Conflicting identifiers are ambiguous; do not let either alias mask it.
    return [];
  }

  if (validLibraryID && itemKey) {
    aliases.add(`library-item:${libraryID}:${itemKey}`);
  }

  return [...aliases];
}

function normalizeRelationURIs(item: any): string[] {
  if (!item.relations) return [];
  if (Array.isArray(item.relations)) return item.relations;

  const relations: string[] = [];
  for (const value of Object.values(item.relations)) {
    if (Array.isArray(value)) relations.push(...(value as string[]));
  }
  item.relations = relations;
  return relations;
}

async function getRelations(
  item: any,
  libraryID: any,
  importDate: moment.Moment,
  database: DatabaseWithPort,
  cslStyle: string | undefined,
  activePath: Set<string>
) {
  const relationURIs = normalizeRelationURIs(item);
  if (!relationURIs.length) return [];

  if (
    typeof libraryID !== 'number' ||
    !Number.isSafeInteger(libraryID) ||
    libraryID <= 0
  ) {
    console.warn(
      'Zotero Integration: relationship lookup skipped because library identity is unavailable',
      item?.uri
    );
    return relationURIs;
  }

  // getItemJSONFromRelations uses the caller's internal library ID for every
  // lookup and indexes intermediate results by item key. Expand only URI
  // references whose remote library namespace matches the current item.
  // URI group IDs are not Zotero's internal library IDs and are never inferred.
  const currentURI = parseZoteroItemURI(item?.uri);
  const relationIdentities = relationURIs.map(parseZoteroItemURI);
  if (
    !currentURI ||
    relationIdentities.some(
      (identity) => !identity || identity.libraryURI !== currentURI.libraryURI
    )
  ) {
    console.warn(
      'Zotero Integration: relationship expansion skipped because its library association is unavailable or ambiguous',
      item?.uri
    );
    return relationURIs;
  }

  const relatedItems = await getItemJSONFromRelations(
    libraryID,
    relationURIs,
    database
  );

  if (!Array.isArray(relatedItems)) {
    throw new Error('Zotero returned invalid related-item data.');
  }

  for (let index = 0; index < relatedItems.length; index++) {
    const related = relatedItems[index];
    if (!getCiteKeyFromAny(related)) continue;

    const identityAliases = getItemIdentityAliases(
      related,
      libraryID,
      relationURIs[index]
    );
    if (!identityAliases.length) {
      console.warn(
        'Zotero Integration: related item was not expanded because its identity is unavailable or ambiguous',
        related?.uri
      );
      relatedItems[index] = { uri: relationURIs[index] };
      continue;
    }

    await processItem(
      related,
      importDate,
      database,
      cslStyle,
      true,
      activePath,
      libraryID,
      identityAliases
    );
  }

  return relatedItems;
}

async function processItem(
  item: any,
  importDate: moment.Moment,
  database: DatabaseWithPort,
  cslStyle?: string,
  skipRelations?: boolean,
  activePath: Set<string> = new Set(),
  traversalLibraryID?: number,
  resolvedIdentityAliases?: string[]
) {
  const citekey = getCiteKeyFromAny(item);
  const identityLibraryID =
    typeof item?.libraryID === 'number'
      ? item.libraryID
      : citekey?.library ?? traversalLibraryID;
  const resolvedCiteKey = citekey
    ? { ...citekey, library: citekey.library ?? identityLibraryID }
    : null;
  const identityAliases =
    resolvedIdentityAliases ?? getItemIdentityAliases(item, identityLibraryID);
  const alreadyActive = identityAliases.some((identity) =>
    activePath.has(identity)
  );
  const canExpandRelations = identityAliases.length > 0 && !alreadyActive;

  if (!identityAliases.length) {
    if (normalizeRelationURIs(item).length) {
      console.warn(
        'Zotero Integration: relationship expansion skipped because item identity is unavailable or ambiguous',
        item?.uri
      );
    }
  }

  if (canExpandRelations) {
    identityAliases.forEach((identity) => activePath.add(identity));
  }
  try {
    item.importDate = importDate;
    // legacy
    item.exportDate = importDate;
    item.desktopURI =
      item.select || getLocalURI('select', item.uri, item.itemKey);

    if (item.accessDate) {
      item.accessDate = moment(item.accessDate);
    }

    if (item.dateAdded) {
      item.dateAdded = moment(item.dateAdded);
    }

    if (item.dateModified) {
      item.dateModified = moment(item.dateModified);
    }

    if (resolvedCiteKey) {
      if (!item.citekey) {
        item.citekey = resolvedCiteKey.key;
      }

      if (!item.citationKey) {
        item.citationKey = resolvedCiteKey.key;
      }

      try {
        item.date = await getIssueDateFromCiteKey(resolvedCiteKey, database);
      } catch {
        // We don't particularly care about this
      }

      try {
        item.collections = await getCollectionFromCiteKey(
          resolvedCiteKey,
          database
        );
      } catch {
        // We don't particularly care about this
      }

      try {
        item.bibliography = await getBibFromCiteKey(
          resolvedCiteKey,
          database,
          cslStyle
        );
      } catch {
        item.bibliography = 'Error generating bibliography';
      }
    }

    if (item.notes) {
      for (const note of item.notes) {
        if (!resolvedCiteKey) continue;
        await processNote(
          resolvedCiteKey,
          note,
          importDate,
          database,
          cslStyle,
          activePath,
          canExpandRelations,
          identityAliases.length > 0
        );
      }
    }

    if (item.attachments) {
      for (const attachment of item.attachments) {
        processAttachment(attachment);
      }
    }

    if (!skipRelations) {
      if (canExpandRelations) {
        item.relations = await getRelations(
          item,
          identityLibraryID,
          importDate,
          database,
          cslStyle,
          activePath
        );
      } else {
        normalizeRelationURIs(item);
      }
    }
  } finally {
    if (canExpandRelations) {
      identityAliases.forEach((identity) => activePath.delete(identity));
    }
  }
}

function generateHelpfulTemplateError(e: Error, template: string) {
  const message = e.message;

  try {
    if (message) {
      const match = message.match(/\[Line (\d+), Column (\d+)]/);

      if (match) {
        const lines = template.split(/\n/g);
        const line = lines[Number(match[1]) - 1];
        const indicator = ' '.repeat(Number(match[2]) - 1) + '^';

        return `${message}\n\n${line}\n${indicator}`;
      }
    }
  } catch {
    //
  }

  return message;
}

function errorToHelpfulNotification(
  e: Error,
  templatePath: string,
  template: string
) {
  new Notice(
    createFragment((f) => {
      f.createSpan({
        text: `Error parsing template "${templatePath}": `,
      });
      f.createEl('code', {
        text: generateHelpfulTemplateError(e, template),
      });
    }),
    10000
  );
}

function errorToHelpfulError(e: Error, templatePath: string, template: string) {
  return new Error(
    `Error parsing template "${templatePath}": ${generateHelpfulTemplateError(
      e,
      template
    )}`
  );
}

export async function renderTemplates(
  params: ExportToMarkdownParams,
  templateData: Record<any, any>,
  existingAnnotations: string,
  shouldThrow?: boolean
) {
  const { template, headerTemplate, annotationTemplate, footerTemplate } =
    await getTemplates(params);

  if (!template && !headerTemplate && !annotationTemplate && !footerTemplate) {
    throw new Error(
      `No templates found for export ${params.exportFormat.name}`
    );
  }

  let main = '';
  let hasPersist = false;

  if (template) {
    try {
      main = await renderTemplate(
        params.exportFormat.templatePath,
        template,
        templateData
      );
      hasPersist = PersistExtension.hasPersist(main);
    } catch (e) {
      if (shouldThrow) {
        throw errorToHelpfulError(
          e,
          params.exportFormat.templatePath,
          template
        );
      } else {
        errorToHelpfulNotification(
          e,
          params.exportFormat.templatePath,
          template
        );
        return false;
      }
    }

    return hasPersist ? appendExportDate(main) : main;
  }

  // Legacy templates
  let header = '';
  let annotations = '';
  let footer = '';

  try {
    header = headerTemplate
      ? await renderTemplate(
          params.exportFormat.headerTemplatePath,
          headerTemplate,
          templateData
        )
      : '';
  } catch (e) {
    if (shouldThrow) {
      throw errorToHelpfulError(
        e,
        params.exportFormat.headerTemplatePath,
        headerTemplate
      );
    } else {
      errorToHelpfulNotification(
        e,
        params.exportFormat.headerTemplatePath,
        headerTemplate
      );
      return false;
    }
  }

  try {
    annotations = annotationTemplate
      ? await renderTemplate(
          params.exportFormat.annotationTemplatePath,
          annotationTemplate,
          templateData
        )
      : '';
  } catch (e) {
    if (shouldThrow) {
      throw errorToHelpfulError(
        e,
        params.exportFormat.annotationTemplatePath,
        annotationTemplate
      );
    } else {
      errorToHelpfulNotification(
        e,
        params.exportFormat.annotationTemplatePath,
        annotationTemplate
      );
      return false;
    }
  }

  try {
    footer = footerTemplate
      ? await renderTemplate(
          params.exportFormat.footerTemplatePath,
          footerTemplate,
          templateData
        )
      : '';
  } catch (e) {
    if (shouldThrow) {
      throw errorToHelpfulError(
        e,
        params.exportFormat.footerTemplatePath,
        footerTemplate
      );
    } else {
      errorToHelpfulNotification(
        e,
        params.exportFormat.footerTemplatePath,
        footerTemplate
      );
      return false;
    }
  }

  const output: string[] = [];

  if (headerTemplate && header.trim()) {
    output.push(header);
  }

  const haveAnnotations =
    annotationTemplate && (existingAnnotations + annotations).trim();

  if (haveAnnotations) {
    output.push(wrapAnnotationTemplate(existingAnnotations + annotations));
  }

  if (footerTemplate && footer.trim()) {
    output.push(footer);
  }

  return haveAnnotations ? appendExportDate(output.join('')) : output.join('');
}

export function getATemplatePath({ exportFormat }: ExportToMarkdownParams) {
  return (
    exportFormat.templatePath ||
    exportFormat.headerTemplatePath ||
    exportFormat.annotationTemplatePath ||
    exportFormat.footerTemplatePath ||
    ''
  );
}

async function getAttachmentData(item: any, database: DatabaseWithPort) {
  let mappedAttachments: Record<string, any> = {};

  try {
    const citekey = getCiteKeyFromAny(item);
    if (citekey) {
      const fullAttachmentData = await getAttachmentsFromCiteKey(
        citekey,
        database
      );

      mappedAttachments = ((fullAttachmentData || []) as any[]).reduce<
        Record<string, any>
      >((col, a) => {
        if (a?.path) {
          col[a.path] = a;
        }
        return col;
      }, {});
    }
  } catch (e) {
    console.error(e);
  }

  return mappedAttachments;
}

async function getTemplateData(
  markdownPath: string,
  item: any,
  lastImportDate: moment.Moment
) {
  const attachments = Array.isArray(item.attachments) ? item.attachments : [];
  const firstAnnots = attachments.find((a: any) => a.annotations?.length);

  item.annotations = firstAnnots?.annotations ?? [];
  item.lastImportDate = lastImportDate;
  item.lastExportDate = lastImportDate;
  item.isFirstImport = lastImportDate.valueOf() === 0;

  return await applyBasicTemplates(markdownPath, item);
}

function getRequiredLibraryID(citeKeys: CiteKey[]): number | null {
  const libraries = citeKeys.map((citeKey) => citeKey.library);
  if (
    libraries.some(
      (libraryID) =>
        typeof libraryID !== 'number' ||
        !Number.isSafeInteger(libraryID) ||
        libraryID <= 0
    )
  ) {
    return null;
  }

  const [libraryID, ...otherLibraries] = libraries;
  if (typeof libraryID !== 'number') return null;
  if (otherLibraries.some((other) => other !== libraryID)) return null;
  return libraryID;
}

function validateRootItemData(
  citeKeys: CiteKey[],
  itemData: unknown,
  requestedLibraryID: number
): string | null {
  if (!Array.isArray(itemData)) {
    return 'Zotero did not return a valid item list.';
  }
  if (!itemData.length) {
    return `Zotero returned no item data for: ${citeKeys
      .map((citeKey) => citeKey.key)
      .join(', ')}.`;
  }

  const remaining = new Map<string, number>();
  for (const citeKey of citeKeys) {
    remaining.set(citeKey.key, (remaining.get(citeKey.key) ?? 0) + 1);
  }

  for (const item of itemData) {
    const citeKey = getCiteKeyFromAny(item);
    const count = citeKey ? remaining.get(citeKey.key) ?? 0 : 0;
    if (!citeKey || !count) {
      return 'Zotero returned incomplete or unexpected bibliographic data.';
    }
    if (
      item?.libraryID !== undefined &&
      (typeof item.libraryID !== 'number' ||
        !Number.isSafeInteger(item.libraryID) ||
        item.libraryID <= 0 ||
        item.libraryID !== requestedLibraryID)
    ) {
      return 'Zotero returned an item associated with a different or invalid library.';
    }
    // The item.citationkey request below is constrained to requestedLibraryID.
    // When the returned record omits libraryID, that retrieval contract safely
    // supplies the identity; this does not fall back to a personal-library ID.
    if (count === 1) remaining.delete(citeKey.key);
    else remaining.set(citeKey.key, count - 1);
  }

  if (remaining.size) {
    return `Zotero returned data for only some selected items: ${[
      ...remaining.keys(),
    ].join(', ')}.`;
  }

  return null;
}

function showImportDataError(message: string) {
  new Notice(`${message} No reference notes were changed.`, 10000);
}

export async function exportToMarkdown(
  params: ExportToMarkdownParams,
  explicitCiteKeys?: CiteKey[]
): Promise<string[]> {
  const importDate = moment();
  const { database, exportFormat, settings } = params;
  const sourcePath = getATemplatePath(params);
  const canExtract = doesEXEExist();

  const citeKeys = explicitCiteKeys
    ? explicitCiteKeys
    : await getCiteKeys(database);
  if (!citeKeys.length) return [];

  const libraryID = getRequiredLibraryID(citeKeys);
  if (libraryID === null) {
    showImportDataError(
      'Cannot determine one Zotero library for the selected items. Select items from a single library and try again.'
    );
    return [];
  }

  let itemData: unknown;
  try {
    itemData = await getItemJSONFromCiteKeys(citeKeys, database, libraryID);
  } catch (e) {
    console.error(e);
    showImportDataError(
      `Unable to retrieve selected items from Zotero: ${e.message}`
    );
    return [];
  }

  const itemDataError = validateRootItemData(citeKeys, itemData, libraryID);
  if (itemDataError) {
    showImportDataError(itemDataError);
    return [];
  }
  const rootItems = itemData as any[];

  // Variable to store the paths of the markdown files that will be created on import.
  // This is an array of an interface defined by a citekey and a path.
  // We first store the citekey in the order of the retrieved item data to save the order input by the user.
  // Further down below, when the Markdown file path has been sanitized, we associate the path to the key.
  const createdOrUpdatedMarkdownFiles: string[] = [];

  try {
    for (const item of rootItems) {
      await processItem(
        item,
        importDate,
        database,
        exportFormat.cslStyle,
        false,
        new Set(),
        libraryID
      );
    }
  } catch (e) {
    console.error(e);
    showImportDataError(
      `Unable to process selected Zotero relationship data: ${e.message}`
    );
    return [];
  }

  const vaultRoot = getVaultRoot();
  const toRender: Map<
    string,
    {
      item: any;
      file: TFile;
      fileContent: string;
      lastImportDate: moment.Moment;
      existingAnnotations: string;
    }
  > = new Map();

  const queueRender = async (markdownPath: string, item: any) => {
    if (!toRender.has(markdownPath)) {
      const existingMarkdownFile = app.vault.getAbstractFileByPath(
        markdownPath
      ) as TFile;
      const existingMarkdown = existingMarkdownFile
        ? await app.vault.read(existingMarkdownFile as TFile)
        : '';
      const existingAnnotations = existingMarkdownFile
        ? getExistingAnnotations(existingMarkdown)
        : '';
      const lastImportDate = existingMarkdownFile
        ? getLastExport(existingMarkdown)
        : moment(0);

      toRender.set(markdownPath, {
        item,
        file: existingMarkdownFile,
        fileContent: existingMarkdown,
        lastImportDate,
        existingAnnotations,
      });
    }
  };

  const getMarkdownPath = async (pathTemplateData: any) => {
    return normalizePath(
      sanitizeFilePath(
        removeStartingSlash(
          await renderTemplate(
            sourcePath,
            exportFormat.outputPathTemplate,
            pathTemplateData
          )
        )
      )
    );
  };

  for (let i = 0, len = rootItems.length; i < len; i++) {
    const item = rootItems[i];
    const attachments = Array.isArray(item.attachments) ? item.attachments : [];
    const attachmentData = await getAttachmentData(item, database);

    if (!attachments.length) {
      const pathTemplateData = await applyBasicTemplates(sourcePath, {
        annotations: [],
        ...item,
      });
      const markdownPath = await getMarkdownPath(pathTemplateData);

      await queueRender(markdownPath, item);
      continue;
    }

    for (let j = 0, jLen = attachments.length; j < jLen; j++) {
      const attachment = attachments[j];
      const attachmentPath = attachment.path;
      const isPDF = attachmentPath?.endsWith('.pdf');

      const pathTemplateData = await applyBasicTemplates(sourcePath, {
        annotations: [],
        ...attachment,
        ...item,
      });

      const imageRelativePath = exportFormat.imageOutputPathTemplate
        ? normalizePath(
            sanitizeFilePath(
              removeStartingSlash(
                await renderTemplate(
                  sourcePath,
                  exportFormat.imageOutputPathTemplate,
                  pathTemplateData
                )
              )
            )
          )
        : '';

      const imageOutputPath = path.resolve(vaultRoot, imageRelativePath);

      const imageBaseName = exportFormat.imageBaseNameTemplate
        ? sanitizeFilePath(
            removeStartingSlash(
              await renderTemplate(
                sourcePath,
                exportFormat.imageBaseNameTemplate,
                pathTemplateData
              )
            )
          )
        : 'image';

      const markdownPath = await getMarkdownPath(pathTemplateData);

      let annots: any[] = [];

      attachmentData[attachmentPath]?.annotations?.forEach((annot: any) => {
        annots.push(
          convertNativeAnnotation(
            annot,
            attachment,
            imageOutputPath,
            imageRelativePath,
            imageBaseName,
            true
          )
        );
      });

      if (annots.length && settings.shouldConcat) {
        annots = concatAnnotations(annots);
      }

      if (isPDF && canExtract) {
        try {
          const res = await extractAnnotations(
            attachmentPath,
            {
              imageBaseName: imageBaseName,
              imageDPI: settings.pdfExportImageDPI,
              imageFormat: settings.pdfExportImageFormat,
              imageOutputPath: imageOutputPath,
              imageQuality: settings.pdfExportImageQuality,
              attemptOCR: settings.pdfExportImageOCR,
              ocrLang: settings.pdfExportImageOCRLang,
              tesseractPath: settings.pdfExportImageTesseractPath,
              tessDataDir: settings.pdfExportImageTessDataDir,
            },
            settings.exeOverridePath
          );

          let extracted = JSON.parse(res);

          for (const e of extracted) {
            processAnnotation(e, attachment, imageRelativePath);
          }

          if (settings.shouldConcat && extracted.length) {
            extracted = concatAnnotations(extracted);
          }

          annots.push(...extracted);
        } catch (e) {
          //
        }
      }

      if (annots.length) {
        attachment.annotations = annots;
      }

      await queueRender(markdownPath, item);
    }
  }

  for (const [markdownPath, data] of toRender.entries()) {
    try {
      const { existingAnnotations, file, fileContent, item, lastImportDate } =
        data;

      const templateData = await getTemplateData(
        markdownPath,
        item,
        lastImportDate
      );
      const rendered = await renderTemplates(
        params,
        PersistExtension.prepareTemplateData(templateData, fileContent),
        existingAnnotations
      );

      if (!rendered) continue;

      if (file) {
        await app.vault.modify(file, rendered);
      } else {
        await mkMDDir(markdownPath);
        await app.vault.create(markdownPath, rendered);
      }

      createdOrUpdatedMarkdownFiles.push(markdownPath);
    } catch (e) {
      new Notice(
        `Import failed for ${markdownPath}, check developer console for details`,
        7000
      );
      console.error(e);
    }
  }

  return createdOrUpdatedMarkdownFiles;
}

export async function renderCiteTemplate(params: RenderCiteTemplateParams) {
  const importDate = moment();
  const { database, format } = params;
  const citeKeys = await getCiteKeys(database);

  if (!citeKeys.length) return null;

  const libraryID = getRequiredLibraryID(citeKeys);
  if (libraryID === null) {
    showImportDataError(
      'Cannot determine one Zotero library for the selected items. Select items from a single library and try again.'
    );
    return null;
  }
  let itemData: any[];
  try {
    itemData = await getItemJSONFromCiteKeys(citeKeys, database, libraryID);
  } catch (e) {
    console.error(e);
    showImportDataError(
      `Unable to retrieve selected items from Zotero: ${e.message}`
    );
    return null;
  }

  const itemDataError = validateRootItemData(citeKeys, itemData, libraryID);
  if (itemDataError) {
    showImportDataError(itemDataError);
    return null;
  }

  const output: string[] = [];

  for (const item of itemData) {
    try {
      await processItem(
        item,
        importDate,
        database,
        format.cslStyle,
        false,
        new Set(),
        libraryID
      );
    } catch (e) {
      console.error(e);
      showImportDataError(
        `Unable to process selected Zotero relationship data: ${e.message}`
      );
      return null;
    }

    const attachments = Array.isArray(item.attachments) ? item.attachments : [];
    const firstAnnots = attachments.find((a: any) => a.annotations?.length);

    const templateData = {
      attachment: firstAnnots || attachments.length ? attachments[0] : null,
      ...item,
    };

    output.push(await renderTemplate('', format.template, templateData));
  }

  return output.join(' ');
}

function getAStyle(settings: ZoteroConnectorSettings) {
  const exportStyle = settings.exportFormats.find((f) => !!f.cslStyle);

  if (exportStyle) {
    return exportStyle.cslStyle;
  }

  const citeStyle = settings.citeFormats.find((f) => !!f.cslStyle);

  if (citeStyle) {
    return citeStyle.cslStyle;
  }
}

export async function dataExplorerPrompt(settings: ZoteroConnectorSettings) {
  const database = { database: settings.database, port: settings.port };
  const citeKeys = await getCiteKeys(database);
  const canExtract = doesEXEExist();

  if (!citeKeys.length) return null;

  const libraryID = getRequiredLibraryID(citeKeys);
  if (libraryID === null) {
    showImportDataError(
      'Cannot determine one Zotero library for the selected items. Select items from a single library and try again.'
    );
    return null;
  }
  let itemData: any;
  try {
    itemData = await getItemJSONFromCiteKeys(citeKeys, database, libraryID);
  } catch (e) {
    console.error(e);
    showImportDataError(
      `Unable to retrieve selected items from Zotero: ${e.message}`
    );
    return null;
  }

  const itemDataError = validateRootItemData(citeKeys, itemData, libraryID);
  if (itemDataError) {
    showImportDataError(itemDataError);
    return null;
  }

  const importDate = moment();
  const style = getAStyle(settings);
  const vaultRoot = getVaultRoot();

  for (const item of itemData) {
    try {
      await processItem(
        item,
        importDate,
        database,
        style,
        false,
        new Set(),
        libraryID
      );
    } catch (e) {
      console.error(e);
      showImportDataError(
        `Unable to process selected Zotero relationship data: ${e.message}`
      );
      return null;
    }

    const attachments = Array.isArray(item.attachments) ? item.attachments : [];
    const attachmentData = await getAttachmentData(item, database);

    for (const attachment of attachments) {
      const attachmentPath = attachment.path;
      let annots: any[] = [];

      attachmentData[attachmentPath]?.annotations?.forEach((annot: any) => {
        annots.push(
          convertNativeAnnotation(
            annot,
            attachment,
            path.join(vaultRoot, 'output_path'),
            'base_name',
            'output_path'
          )
        );
      });

      if (settings.shouldConcat && annots.length) {
        annots = concatAnnotations(annots);
      }

      if (attachmentPath?.endsWith('.pdf') && canExtract) {
        try {
          const res = await extractAnnotations(
            attachmentPath,
            {
              noWrite: true,
              imageBaseName: 'base_name',
              imageDPI: settings.pdfExportImageDPI,
              imageFormat: settings.pdfExportImageFormat,
              imageOutputPath: path.join(vaultRoot, 'output_path'),
              imageQuality: settings.pdfExportImageQuality,
              attemptOCR: settings.pdfExportImageOCR,
              ocrLang: settings.pdfExportImageOCRLang,
              tesseractPath: settings.pdfExportImageTesseractPath,
              tessDataDir: settings.pdfExportImageTessDataDir,
            },
            settings.exeOverridePath
          );

          let extracted = JSON.parse(res);

          for (const e of extracted) {
            processAnnotation(e, attachment, 'output_path');
          }

          if (settings.shouldConcat && extracted.length) {
            extracted = concatAnnotations(extracted);
          }

          annots.push(...extracted);
        } catch (e) {
          return false;
        }
      }

      if (annots.length) {
        attachment.annotations = annots;
      }
    }
  }

  await Promise.all(
    itemData.map(async (data: any) => {
      await getTemplateData('', data, moment(0));
    })
  );

  return itemData;
}
