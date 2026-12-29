import JSZip from 'jszip';
import type {
  BookAnalysis,
  ChapterData,
  ConversionOptions,
  ConversionResult,
  ConversionStats,
  LoadedBook,
  SourceEpubInfo,
} from '../types.ts';
import {
  convertTextPipeline,
  decodeTextBuffer,
  parseCustomDictionary,
  parseTxtIntoChapters,
  scanAmbiguousCharacters,
  type TextConvertConfig,
} from './converter.ts';
import {
  applyKindleOpfRecipe,
  buildKindleVerificationReport,
  decodeBasicXmlEntities,
  detectExistingVerticalCss,
  escapeXml,
  inspectOpfXml,
} from './kindleRecipe.ts';
import { generateCoverBlob } from './coverGenerator.ts';

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function safeDecodeUriComponent(str: string): string {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function getDirName(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx + 1);
}

function joinPath(baseDir: string, relHref: string): string {
  const cleanRel = relHref.split('#')[0].split('?')[0];
  if (!baseDir) return normalizePath(cleanRel);
  return normalizePath(baseDir + cleanRel);
}

function normalizePath(p: string): string {
  const parts = p.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function relativePath(fromDir: string, toPath: string): string {
  const fromParts = fromDir.split('/').filter(Boolean);
  const toParts = toPath.split('/').filter(Boolean);
  let i = 0;
  while (i < fromParts.length && i < toParts.length && fromParts[i] === toParts[i]) {
    i += 1;
  }
  const ups = fromParts.slice(i).map(() => '..');
  const rest = toParts.slice(i);
  return [...ups, ...rest].join('/');
}

function buildTextConfig(options: ConversionOptions): TextConvertConfig {
  return {
    convertToTraditional: options.convertToTraditional,
    useTaiwanPhrases: options.useTaiwanPhrases,
    convertTaiwanPunctuation: options.convertTaiwanPunctuation,
    punctuation: options.punctuation,
    customDict: parseCustomDictionary(options.customDictionaryText),
  };
}

/**
 * Strip HTML tags to plain text for chapter previews, stats, and TXT/PDF export.
 */
export function extractPlainTextFromXhtml(xhtml: string): string {
  const bodyMatch = xhtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const body = bodyMatch ? bodyMatch[1] : xhtml;
  const cleaned = body
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote|tr|section)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  return decodeHtmlEntities(cleaned)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractTitleFromXhtml(xhtml: string, fallback: string): string {
  const headingMatch = xhtml.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
  if (headingMatch) {
    const t = decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, '')).trim();
    if (t) return t;
  }
  const titleMatch = xhtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const t = decodeHtmlEntities(titleMatch[1]).trim();
    if (t && t.toLowerCase() !== 'unknown') return t;
  }
  return fallback;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&hellip;/gi, '…')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Safely convert text nodes inside XML/XHTML without corrupting tags, attributes,
 * <style>, <script>, XML declarations, CDATA, or XML entities.
 * Ensures tate-chu-yoko <span> tags are ONLY inserted inside <body> prose (never in <title>, <head>, <code>, <pre>).
 */
export function convertXmlTextNodes(
  xml: string,
  cfg: TextConvertConfig,
  opts?: {
    targetLanguage?: string;
    injectCssHref?: string;
    wrapTateChuYoko?: boolean;
  },
): {
  xml: string;
  changedChars: number;
  punctuationFixes: number;
  customDictHits: number;
} {
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  // Tokenize XML preserving comments, CDATA, style/script blocks, processing instructions, doctype, and tags
  const tokenRegex =
    /(<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<style\b[^>]*>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>|<[^>]+>)/gi;

  const parts = xml.split(tokenRegex);
  let inBody = false;
  let excludedDepth = 0;
  const EXCLUDED_TCY_TAGS = new Set(['title', 'head', 'code', 'pre', 'rt', 'svg', 'math']);

  const convertedParts = parts.map((part, idx) => {
    if (!part) return '';
    // Odd indices are matched XML tokens (tags / comments / style / script / PI)
    if (idx % 2 === 1) {
      if (opts?.targetLanguage && /^<html\b/i.test(part)) {
        return updateHtmlLangAttributes(part, opts.targetLanguage);
      }
      // Track <body> and excluded container tags for safe tate-chu-yoko insertion
      if (/^<body\b/i.test(part) && !/\/>$/.test(part)) {
        inBody = true;
      } else if (/^<\/body\b/i.test(part)) {
        inBody = false;
      } else {
        const openMatch = part.match(/^<([a-zA-Z][\w:-]*)\b/);
        const closeMatch = part.match(/^<\/([a-zA-Z][\w:-]*)\b/);
        if (openMatch && !/\/>$/.test(part)) {
          if (EXCLUDED_TCY_TAGS.has(openMatch[1].toLowerCase())) {
            excludedDepth += 1;
          }
        } else if (closeMatch) {
          if (EXCLUDED_TCY_TAGS.has(closeMatch[1].toLowerCase()) && excludedDepth > 0) {
            excludedDepth -= 1;
          }
        }
      }
      return part;
    }

    const canWrapTcy = Boolean(opts?.wrapTateChuYoko && inBody && excludedDepth === 0);

    // Text node: convert only non-entity chunks, optionally converting punctuation entities
    const entitySplit = part.split(/(&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][\w.-]*);)/g);
    return entitySplit
      .map((seg, sIdx) => {
        if (!seg) return '';
        if (sIdx % 2 === 1) {
          // Entity token
          if (cfg.convertTaiwanPunctuation && cfg.punctuation.convertQuotes) {
            if (seg === '&ldquo;') {
              punctuationFixes += 1;
              return '「';
            }
            if (seg === '&rdquo;') {
              punctuationFixes += 1;
              return '」';
            }
            if (seg === '&lsquo;') {
              punctuationFixes += 1;
              return '『';
            }
            if (seg === '&rsquo;') {
              punctuationFixes += 1;
              return '』';
            }
          }
          if (cfg.convertTaiwanPunctuation && cfg.punctuation.normalizeEllipsisAndDash) {
            if (seg === '&hellip;') {
              punctuationFixes += 1;
              return '……';
            }
            if (seg === '&mdash;') {
              punctuationFixes += 1;
              return '——';
            }
          }
          return seg;
        }
        // Literal text segment
        if (!seg.trim()) return seg;
        const res = convertTextPipeline(seg, cfg);
        changedChars += res.changedChars;
        punctuationFixes += res.punctuationFixes;
        customDictHits += res.customDictHits;
        // Escape any raw < or > or & introduced by custom dictionary
        const safe = res.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        if (canWrapTcy) {
          return safe.replace(/(?<![0-9A-Za-z])(\d{2})(?![0-9A-Za-z])/g, '<span class="tcy">$1</span>');
        }
        return safe;
      })
      .join('');
  });

  let outXml = convertedParts.join('');

  if (opts?.injectCssHref) {
    const linkTag = `  <link rel="stylesheet" type="text/css" href="${escapeXml(opts.injectCssHref)}"/>`;
    if (/<\/head>/i.test(outXml)) {
      outXml = outXml.replace(/<\/head>/i, `${linkTag}\n</head>`);
    }
  }

  return {
    xml: outXml,
    changedChars,
    punctuationFixes,
    customDictHits,
  };
}

function updateHtmlLangAttributes(htmlOpenTag: string, lang: string): string {
  let tag = htmlOpenTag;
  if (/\bxml:lang\s*=\s*["'][^"']*["']/i.test(tag)) {
    tag = tag.replace(/\bxml:lang\s*=\s*["'][^"']*["']/i, `xml:lang="${lang}"`);
  } else {
    tag = tag.replace(/>$/, ` xml:lang="${lang}">`);
  }
  if (/(?<![:\w-])lang\s*=\s*["'][^"']*["']/i.test(tag)) {
    tag = tag.replace(/(?<![:\w-])lang\s*=\s*["'][^"']*["']/i, `lang="${lang}"`);
  } else {
    tag = tag.replace(/>$/, ` lang="${lang}">`);
  }
  return tag;
}

/**
 * Parse an uploaded file (.txt or .epub) into a LoadedBook structure.
 */
export async function loadBookFile(file: File): Promise<LoadedBook> {
  const arrayBuffer = await file.arrayBuffer();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'epub') {
    return loadEpubFromBuffer(arrayBuffer, file.name);
  }
  if (ext === 'txt' || ext === 'md') {
    return loadTxtFromBuffer(arrayBuffer, file.name);
  }
  throw new Error(
    `目前瀏覽器端直接支援 .epub 與 .txt 書檔（收到的格式為 .${ext || '未知'}）。若為 .mobi / .azw3，建議先用 Calibre 轉成 .epub 再拖入。`,
  );
}

export function loadTxtFromBuffer(arrayBuffer: ArrayBuffer, fileName: string): LoadedBook {
  const rawText = decodeTextBuffer(arrayBuffer);
  const baseName = fileName.replace(/\.[^.]+$/, '');
  const parsed = parseTxtIntoChapters(rawText, baseName, true);
  return {
    fileName,
    sourceType: 'txt',
    fileSize: arrayBuffer.byteLength,
    arrayBuffer,
    rawText,
    title: parsed.title || baseName,
    author: parsed.author || '',
    publisher: '',
    chapters: parsed.chapters,
  };
}

interface ManifestItem {
  id: string;
  href: string;
  rawHref: string;
  mediaType: string;
  properties: string;
}

function parseManifestItems(opfXml: string): ManifestItem[] {
  const items: ManifestItem[] = [];
  const itemRegex = /<item\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(opfXml)) !== null) {
    const attrs = match[1];
    const id = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1] ?? '';
    const rawHref = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? '';
    const mediaType = attrs.match(/\bmedia-type\s*=\s*["']([^"']+)["']/i)?.[1] ?? '';
    const properties = attrs.match(/\bproperties\s*=\s*["']([^"']+)["']/i)?.[1] ?? '';
    if (id && rawHref) {
      items.push({
        id,
        href: safeDecodeUriComponent(rawHref),
        rawHref,
        mediaType,
        properties,
      });
    }
  }
  return items;
}

function parseSpineIdrefs(opfXml: string): string[] {
  const spineMatch = opfXml.match(/<spine\b[^>]*>([\s\S]*?)<\/spine>/i);
  if (!spineMatch) return [];
  const ids: string[] = [];
  const refRegex = /<itemref\b[^>]*\bidref\s*=\s*["']([^"']+)["'][^>]*\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = refRegex.exec(spineMatch[1])) !== null) {
    ids.push(m[1]);
  }
  return ids;
}

function findCoverItemInManifest(opfXml: string, manifest: ManifestItem[]): ManifestItem | null {
  const propCover = manifest.find((i) => /\bcover-image\b/i.test(i.properties));
  if (propCover) return propCover;

  const metaCoverMatch =
    opfXml.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\bcontent\s*=\s*["']([^"']+)["']/i) ??
    opfXml.match(/<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']cover["']/i);
  if (metaCoverMatch) {
    const coverId = metaCoverMatch[1];
    const found = manifest.find((i) => i.id === coverId);
    if (found) return found;
  }

  return manifest.find((i) => /^image\//i.test(i.mediaType) && /cover/i.test(i.id + i.href)) ?? null;
}

function findZipEntry(zip: JSZip, opfDir: string, item: ManifestItem): { path: string; entry: JSZip.JSZipObject } | null {
  const decodedPath = joinPath(opfDir, item.href);
  const decodedEntry = zip.file(decodedPath);
  if (decodedEntry) return { path: decodedPath, entry: decodedEntry };

  const rawPath = joinPath(opfDir, item.rawHref);
  const rawEntry = zip.file(rawPath);
  if (rawEntry) return { path: rawPath, entry: rawEntry };

  return null;
}

export async function loadEpubFromBuffer(
  arrayBuffer: ArrayBuffer,
  fileName: string,
): Promise<LoadedBook> {
  const zip = await JSZip.loadAsync(arrayBuffer);

  // Locate OPF via META-INF/container.xml
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) {
    throw new Error('這個 EPUB 缺少 META-INF/container.xml，檔案可能損毀或受 DRM 保護。');
  }
  const containerXml = await containerFile.async('string');
  const rootfileMatch = containerXml.match(/\bfull-path\s*=\s*["']([^"']+)["']/i);
  if (!rootfileMatch) {
    throw new Error('無法在 container.xml 中找到 OPF 路徑。');
  }
  const opfPath = normalizePath(safeDecodeUriComponent(rootfileMatch[1]));
  const opfEntry = zip.file(opfPath) ?? zip.file(normalizePath(rootfileMatch[1]));
  if (!opfEntry) {
    throw new Error(`找不到 OPF 檔案：${opfPath}`);
  }

  const rawOpfXml = await opfEntry.async('string');
  const opfDir = getDirName(opfPath);
  const meta = inspectOpfXml(rawOpfXml);
  const manifest = parseManifestItems(rawOpfXml);
  const manifestById = new Map(manifest.map((m) => [m.id, m]));
  const spineIds = parseSpineIdrefs(rawOpfXml);

  // Collect CSS & XHTML files to detect existing vertical CSS
  const cssFiles = new Map<string, string>();
  const xhtmlFiles = new Map<string, string>();
  let imageCount = 0;

  for (const item of manifest) {
    const located = findZipEntry(zip, opfDir, item);
    if (!located) continue;
    const { path: fullPath, entry } = located;
    if (/css/i.test(item.mediaType) || fullPath.toLowerCase().endsWith('.css')) {
      cssFiles.set(fullPath, await entry.async('string'));
    } else if (/html|xhtml/i.test(item.mediaType) || /\.(?:xhtml|html|htm)$/i.test(fullPath)) {
      xhtmlFiles.set(fullPath, await entry.async('string'));
    } else if (/^image\//i.test(item.mediaType)) {
      imageCount += 1;
    }
  }

  const verticalStatus = detectExistingVerticalCss(cssFiles, xhtmlFiles);

  // Extract original cover preview data URL if available
  let originalCoverDataUrl: string | null = null;
  const coverItem = findCoverItemInManifest(rawOpfXml, manifest);
  if (coverItem) {
    const locatedCover = findZipEntry(zip, opfDir, coverItem);
    if (locatedCover) {
      const base64 = await locatedCover.entry.async('base64');
      originalCoverDataUrl = `data:${coverItem.mediaType || 'image/jpeg'};base64,${base64}`;
    }
  }

  // Extract chapters in spine order
  const chapters: ChapterData[] = [];
  let idx = 0;
  for (const idref of spineIds) {
    const item = manifestById.get(idref);
    if (!item) continue;
    const located = findZipEntry(zip, opfDir, item);
    if (!located) continue;
    const xhtml = xhtmlFiles.get(located.path);
    if (!xhtml) continue;
    const text = extractPlainTextFromXhtml(xhtml);
    if (!text && chapters.length === 0 && /cover/i.test(located.path + idref)) {
      // Skip blank cover wrapper page from text chapter list
      continue;
    }
    idx += 1;
    const title = extractTitleFromXhtml(xhtml, `第 ${idx} 節`);
    chapters.push({
      id: idref,
      index: idx,
      title,
      originalTitle: title,
      text,
      epubPath: located.path,
    });
  }

  const baseName = fileName.replace(/\.[^.]+$/, '');
  const epubInfo: SourceEpubInfo = {
    opfPath,
    hasExistingVerticalCss: verticalStatus.hasVerticalCss,
    verticalCssFiles: verticalStatus.matchedFiles,
    originalSpineDirection: meta.spineDirection,
    originalPrimaryWritingMode: meta.primaryWritingMode,
    originalLanguage: meta.language,
    hasOriginalCover: Boolean(originalCoverDataUrl),
    originalCoverDataUrl,
    imageCount,
    rawOpfXml,
  };

  return {
    fileName,
    sourceType: 'epub',
    fileSize: arrayBuffer.byteLength,
    arrayBuffer,
    title: meta.title || baseName,
    author: meta.author || '',
    publisher: meta.publisher || '',
    chapters,
    epubInfo,
  };
}

/**
 * Re-parse TXT chapters when user toggles `fixLineBreaksAndChapters`.
 */
export function getEffectiveChapters(book: LoadedBook, options: ConversionOptions): ChapterData[] {
  let chapters = book.chapters;
  if (book.sourceType === 'txt' && book.rawText !== undefined) {
    const baseName = book.fileName.replace(/\.[^.]+$/, '');
    chapters = parseTxtIntoChapters(book.rawText, baseName, options.fixLineBreaksAndChapters).chapters;
  }
  const start = Math.max(1, options.layout.chapterStart || 1);
  const end = options.layout.chapterEnd ?? chapters.length;
  return chapters.slice(start - 1, Math.min(chapters.length, Math.max(start, end)));
}

/**
 * Build a live preview analysis (step ④ 校驗與把關) without generating the full ZIP yet.
 */
export function analyzeBook(book: LoadedBook, options: ConversionOptions): BookAnalysis {
  const cfg = buildTextConfig(options);
  const chapters = getEffectiveChapters(book, options);

  const rawTitle = options.metadata.title.trim() || book.title;
  const rawAuthor = options.metadata.author.trim() || book.author;
  const convertedTitle = convertTextPipeline(rawTitle, cfg).text;
  const convertedAuthor = convertTextPipeline(rawAuthor, cfg).text;

  let totalChars = 0;
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  const chapterPairs: Array<{ title: string; originalText: string; convertedText: string }> = [];
  const previewChapters: Array<{ title: string; paragraphs: string[] }> = [];

  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    const convTitle = convertTextPipeline(ch.title, cfg).text;
    const convBody = convertTextPipeline(ch.text, cfg);
    totalChars += ch.text.length;
    changedChars += convBody.changedChars;
    punctuationFixes += convBody.punctuationFixes;
    customDictHits += convBody.customDictHits;

    chapterPairs.push({
      title: convTitle,
      originalText: ch.text,
      convertedText: convBody.text,
    });

    if (previewChapters.length < 3 && convBody.text.trim()) {
      const paras = convBody.text
        .split(/\n+/)
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 6);
      previewChapters.push({ title: convTitle, paragraphs: paras });
    }
  }

  // Pass exact snippet converter so before/after never drift when Taiwan phrase length changes
  const ambiguousItems = scanAmbiguousCharacters(
    chapterPairs,
    (snippet) => convertTextPipeline(snippet, cfg).text,
  );

  // Build simulated OPF to preview Kindle verification status live
  const baseOpf =
    book.epubInfo?.rawOpfXml ??
    buildFreshOpfSkeleton({
      uuid: 'urn:uuid:preview-book',
      title: convertedTitle,
      author: convertedAuthor,
      publisher: options.metadata.publisher.trim() || book.publisher || '繁字工房',
      language: 'zh-hant',
      chapters: chapters.map((c) => ({ id: c.id, href: `${c.id}.xhtml` })),
      hasCover: true,
      coverExt: 'jpg',
      coverMime: 'image/jpeg',
    });

  const opfRes = applyKindleOpfRecipe({
    opfXml: baseOpf,
    direction: options.direction,
    kindleRecipe: options.kindleRecipe,
    language: options.metadata.language,
    title: convertedTitle,
    author: convertedAuthor,
    publisher: options.metadata.publisher.trim() || book.publisher,
  });

  const cssUntouchedFromSource =
    book.sourceType === 'epub' &&
    options.direction === 'vertical' &&
    Boolean(book.epubInfo?.hasExistingVerticalCss) &&
    options.kindleRecipe.keepVerticalCssUntouched;

  const cssSummary = buildCssSummaryText(book, options, cssUntouchedFromSource);

  const kindlePreview = buildKindleVerificationReport({
    options,
    opfXml: opfRes.opfXml,
    hasVerticalCssInOutput: options.direction === 'vertical',
    cssUntouchedFromSource,
    cssSummary,
  });

  const stats: ConversionStats = {
    chapterCount: chapters.length,
    totalChars,
    changedChars,
    punctuationFixes,
    customDictHits,
    imageCount: book.epubInfo?.imageCount ?? 0,
  };

  return {
    stats,
    convertedTitle,
    convertedAuthor,
    previewChapters,
    ambiguousItems,
    kindlePreview,
  };
}

function buildCssSummaryText(
  book: LoadedBook,
  options: ConversionOptions,
  cssUntouchedFromSource: boolean,
): string {
  if (options.direction === 'horizontal') {
    return '橫排模式（writing-mode: horizontal-tb）';
  }
  if (cssUntouchedFromSource && book.epubInfo) {
    return `原書已具備直排 CSS（${book.epubInfo.verticalCssFiles.join(', ')}），依 Kindle 配方完整保留原 CSS 不動。`;
  }
  if (book.sourceType === 'epub') {
    return '原 EPUB 未偵測到直排 CSS，將附加獨立的 kindle-vertical.css（writing-mode: vertical-rl），不破壞原書樣式。';
  }
  return '由純文字建立 EPUB，套用乾淨的直排 CSS（writing-mode: vertical-rl；字體、字級、行距交由閱讀器決定）。';
}

export function generateVerticalStylesheet(options: ConversionOptions, minimalAddon = false): string {
  const isVertical = options.direction === 'vertical';
  const lines: string[] = [];

  if (isVertical) {
    lines.push('/* Kindle / E-Ink 繁體直排樣式：字體、字級、行距預設交由閱讀器控制 */');
    lines.push('html {');
    lines.push('  writing-mode: vertical-rl;');
    lines.push('  -epub-writing-mode: vertical-rl;');
    lines.push('  -webkit-writing-mode: vertical-rl;');
    lines.push('}');
  } else {
    lines.push('html {');
    lines.push('  writing-mode: horizontal-tb;');
    lines.push('  -epub-writing-mode: horizontal-tb;');
    lines.push('  -webkit-writing-mode: horizontal-tb;');
    lines.push('}');
  }

  if (!minimalAddon) {
    lines.push('');
    lines.push('body {');
    lines.push('  margin: 0;');
    lines.push('  padding: 0;');
    if (options.layout.useCustomTypography) {
      lines.push(`  line-height: ${options.layout.lineHeight};`);
    }
    lines.push('}');
    lines.push('');
    lines.push('h1, h2, h3 {');
    lines.push('  font-weight: 700;');
    lines.push(isVertical ? '  margin: 0 0 0 1.2em;' : '  margin: 1.2em 0 0.8em 0;');
    lines.push('  page-break-after: avoid;');
    lines.push('  break-after: avoid;');
    lines.push('}');
    lines.push('');
    lines.push('p {');
    lines.push(`  text-indent: ${options.layout.textIndentEm}em;`);
    const pGap = options.layout.useCustomTypography ? options.layout.paragraphSpacingEm : 0;
    if (pGap > 0) {
      lines.push(isVertical ? `  margin: 0 0 0 ${pGap}em;` : `  margin: 0 0 ${pGap}em 0;`);
    } else {
      lines.push('  margin: 0;');
    }
    lines.push('}');
  }

  if (isVertical && options.layout.tateChuYoko) {
    lines.push('');
    lines.push('.tcy {');
    lines.push('  text-combine-upright: all;');
    lines.push('  -epub-text-combine: horizontal;');
    lines.push('  -webkit-text-combine: horizontal;');
    lines.push('}');
  }

  return lines.join('\n') + '\n';
}

function buildFreshOpfSkeleton(params: {
  uuid: string;
  title: string;
  author: string;
  publisher: string;
  language: string;
  chapters: Array<{ id: string; href: string }>;
  hasCover: boolean;
  coverExt: string;
  coverMime: string;
}): string {
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const manifestLines: string[] = [
    `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `    <item id="css" href="styles.css" media-type="text/css"/>`,
  ];
  const spineLines: string[] = [];

  if (params.hasCover) {
    manifestLines.push(
      `    <item id="cover-image" href="images/cover.${params.coverExt}" media-type="${params.coverMime}" properties="cover-image"/>`,
    );
    manifestLines.push(
      `    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
    );
    spineLines.push(`    <itemref idref="cover-page" linear="yes"/>`);
  }

  for (const ch of params.chapters) {
    manifestLines.push(
      `    <item id="${escapeXml(ch.id)}" href="${escapeXml(ch.href)}" media-type="application/xhtml+xml"/>`,
    );
    spineLines.push(`    <itemref idref="${escapeXml(ch.id)}"/>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="${escapeXml(params.language)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier id="BookId">${escapeXml(params.uuid)}</dc:identifier>
    <dc:title>${escapeXml(params.title)}</dc:title>
    <dc:creator>${escapeXml(params.author || '佚名')}</dc:creator>
    <dc:publisher>${escapeXml(params.publisher || '繁字工房')}</dc:publisher>
    <dc:language>${escapeXml(params.language)}</dc:language>
    <meta property="dcterms:modified">${modified}</meta>${
      params.hasCover ? '\n    <meta name="cover" content="cover-image"/>' : ''
    }
  </metadata>
  <manifest>
${manifestLines.join('\n')}
  </manifest>
  <spine toc="ncx" page-progression-direction="rtl">
${spineLines.join('\n')}
  </spine>
</package>
`;
}

async function resolveCoverAsset(
  book: LoadedBook,
  convertedTitle: string,
  convertedAuthor: string,
  options: ConversionOptions,
): Promise<{ bytes: Uint8Array; mediaType: string; extension: string } | null> {
  if (options.coverMode === 'keep' && book.sourceType === 'epub') {
    return null; // Signal to keep existing EPUB cover untouched
  }

  if (options.coverMode === 'upload' && options.uploadedCoverDataUrl) {
    const res = await fetch(options.uploadedCoverDataUrl);
    const buf = await res.arrayBuffer();
    const mime = options.uploadedCoverMime || 'image/jpeg';
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
    return { bytes: new Uint8Array(buf), mediaType: mime, extension: ext };
  }

  // Auto-generate cover (only works in browser with DOM canvas; fallback gracefully in Node tests)
  if (typeof document !== 'undefined') {
    try {
      const { blob, mediaType, extension } = await generateCoverBlob({
        title: convertedTitle,
        author: convertedAuthor,
        theme: options.coverTheme,
      });
      const buf = await blob.arrayBuffer();
      return { bytes: new Uint8Array(buf), mediaType, extension };
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Main entry point: convert LoadedBook into EPUB, TXT, or printable PDF/HTML.
 */
export async function convertBook(
  book: LoadedBook,
  options: ConversionOptions,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal,
): Promise<ConversionResult> {
  const checkAbort = () => {
    if (signal?.aborted) {
      throw new DOMException('已取消轉換', 'AbortError');
    }
  };

  checkAbort();
  onProgress?.(5, '準備轉換字典與設定…');
  await yieldToEventLoop();

  const cfg = buildTextConfig(options);
  const rawTitle = options.metadata.title.trim() || book.title;
  const rawAuthor = options.metadata.author.trim() || book.author;
  const convertedTitle = convertTextPipeline(rawTitle, cfg).text;
  const convertedAuthor = convertTextPipeline(rawAuthor, cfg).text;
  const safeBaseName = sanitizeFileName(convertedTitle || book.fileName.replace(/\.[^.]+$/, ''));
  const suffix =
    options.direction === 'vertical'
      ? options.kindleRecipe.enabled && options.outputFormat === 'epub'
        ? '_繁中直排_Kindle'
        : '_繁中直排'
      : '_繁中橫排';

  if (options.outputFormat === 'txt') {
    return exportAsTxt(
      book,
      options,
      cfg,
      convertedTitle,
      convertedAuthor,
      `${safeBaseName}${suffix}.txt`,
      onProgress,
      checkAbort,
    );
  }

  if (options.outputFormat === 'pdf') {
    return exportAsPrintablePdfHtml(
      book,
      options,
      cfg,
      convertedTitle,
      convertedAuthor,
      `${safeBaseName}${suffix}.html`,
      onProgress,
      checkAbort,
    );
  }

  // EPUB output
  if (book.sourceType === 'epub' && book.epubInfo) {
    return convertExistingEpub(
      book,
      book.epubInfo,
      options,
      cfg,
      convertedTitle,
      convertedAuthor,
      `${safeBaseName}${suffix}.epub`,
      onProgress,
      checkAbort,
    );
  }

  return buildNewEpubFromTxt(
    book,
    options,
    cfg,
    convertedTitle,
    convertedAuthor,
    `${safeBaseName}${suffix}.epub`,
    onProgress,
    checkAbort,
  );
}

async function convertExistingEpub(
  book: LoadedBook,
  epubInfo: SourceEpubInfo,
  options: ConversionOptions,
  cfg: TextConvertConfig,
  convertedTitle: string,
  convertedAuthor: string,
  outputFileName: string,
  onProgress?: (percent: number, message: string) => void,
  checkAbort?: () => void,
): Promise<ConversionResult> {
  const srcZip = await JSZip.loadAsync(book.arrayBuffer);
  const outZip = new JSZip();

  // EPUB spec: mimetype MUST be first entry, stored uncompressed
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  const opfDir = getDirName(epubInfo.opfPath);
  const targetLang =
    options.direction === 'vertical' &&
    options.kindleRecipe.enabled &&
    options.kindleRecipe.setLanguageZhHant
      ? 'zh-hant'
      : options.metadata.language.trim() || 'zh-hant';

  const isVertical = options.direction === 'vertical';
  // Rule 4: CSS 直排不動 — if source EPUB already has vertical CSS, leave CSS completely untouched!
  const keepExistingVerticalCssUntouched =
    isVertical &&
    epubInfo.hasExistingVerticalCss &&
    options.kindleRecipe.keepVerticalCssUntouched;

  const needAddonVerticalCss = isVertical && !epubInfo.hasExistingVerticalCss;
  const needAddonHorizontalCss = !isVertical && epubInfo.hasExistingVerticalCss;
  const addonCssRelHref = needAddonVerticalCss
    ? 'styles/kindle-vertical.css'
    : needAddonHorizontalCss
      ? 'styles/horizontal-override.css'
      : null;
  const addonCssFullPath = addonCssRelHref ? joinPath(opfDir, addonCssRelHref) : null;

  // Determine whether user trimmed chapter range
  const effectiveChapters = getEffectiveChapters(book, options);
  const isChapterRangeTrimmed =
    options.layout.chapterStart > 1 ||
    (options.layout.chapterEnd !== null && options.layout.chapterEnd < book.chapters.length);

  let allowedSpineIdrefs: Set<string> | undefined;
  if (isChapterRangeTrimmed) {
    const manifest = parseManifestItems(epubInfo.rawOpfXml);
    const spineIds = parseSpineIdrefs(epubInfo.rawOpfXml);
    const chapterIdSet = new Set(book.chapters.map((c) => c.id));
    const selectedChapterIds = new Set(effectiveChapters.map((c) => c.id));
    // Keep non-chapter spine items (e.g. cover page) plus selected chapter range
    allowedSpineIdrefs = new Set(
      spineIds.filter((id) => !chapterIdSet.has(id) || selectedChapterIds.has(id)),
    );
    // Keep manifest check safe
    void manifest;
  }

  let totalChars = 0;
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  // Resolve cover replacement if user chose auto/upload
  const newCover = await resolveCoverAsset(book, convertedTitle, convertedAuthor, options);
  const origManifest = parseManifestItems(epubInfo.rawOpfXml);
  const existingCoverItem = findCoverItemInManifest(epubInfo.rawOpfXml, origManifest);
  const existingCoverFullPath = existingCoverItem
    ? findZipEntry(srcZip, opfDir, existingCoverItem)?.path ?? null
    : null;

  // If replacing an existing cover with matching media type, overwrite in-place so existing cover.xhtml updates automatically
  const overwriteCoverInPlace = Boolean(
    newCover &&
      existingCoverItem &&
      existingCoverFullPath &&
      existingCoverItem.mediaType.toLowerCase() === newCover.mediaType.toLowerCase(),
  );

  const newCoverRelHref =
    newCover && !overwriteCoverInPlace ? `images/cover-generated.${newCover.extension}` : null;
  const newCoverFullPath = newCoverRelHref ? joinPath(opfDir, newCoverRelHref) : null;

  const entries = Object.values(srcZip.files).filter((f) => !f.dir && f.name !== 'mimetype');
  const totalFiles = entries.length;

  let processedOpfXml = epubInfo.rawOpfXml;

  for (let i = 0; i < entries.length; i += 1) {
    checkAbort?.();
    const entry = entries[i];
    const name = entry.name;
    const lower = name.toLowerCase();

    if (i % 4 === 0 || i === totalFiles - 1) {
      onProgress?.(10 + Math.round(((i + 1) / totalFiles) * 72), `正在處理：${name}`);
      await yieldToEventLoop();
    }

    if (name === epubInfo.opfPath) {
      // Convert metadata strings + apply Kindle OPF recipe later
      continue;
    }

    // In-place cover image replacement
    if (overwriteCoverInPlace && newCover && name === existingCoverFullPath) {
      outZip.file(name, newCover.bytes, { compression: 'DEFLATE' });
      continue;
    }

    // Rule 4: CSS files — NEVER modify existing vertical CSS!
    if (lower.endsWith('.css')) {
      const cssBytes = await entry.async('uint8array');
      outZip.file(name, cssBytes, { compression: 'DEFLATE' });
      continue;
    }

    // XHTML / HTML chapter & nav files
    if (/\.(?:xhtml|html|htm)$/i.test(lower)) {
      const rawHtml = await entry.async('string');
      totalChars += extractPlainTextFromXhtml(rawHtml).length;

      const cssLinkForThisFile = addonCssFullPath
        ? relativePath(getDirName(name), addonCssFullPath)
        : undefined;

      // Only wrap .tcy when we inject stylesheet defining .tcy (never inject undefined .tcy when CSS 直排不動)
      const wrapTcy = Boolean(
        isVertical && options.layout.tateChuYoko && !keepExistingVerticalCssUntouched && addonCssFullPath,
      );

      const converted = convertXmlTextNodes(rawHtml, cfg, {
        targetLanguage: targetLang,
        injectCssHref: cssLinkForThisFile,
        wrapTateChuYoko: wrapTcy,
      });
      changedChars += converted.changedChars;
      punctuationFixes += converted.punctuationFixes;
      customDictHits += converted.customDictHits;
      outZip.file(name, converted.xml, { compression: 'DEFLATE' });
      continue;
    }

    // NCX Table of Contents
    if (lower.endsWith('.ncx')) {
      const rawNcx = await entry.async('string');
      const converted = convertXmlTextNodes(rawNcx, cfg);
      changedChars += converted.changedChars;
      punctuationFixes += converted.punctuationFixes;
      customDictHits += converted.customDictHits;
      outZip.file(name, converted.xml, { compression: 'DEFLATE' });
      continue;
    }

    // All other files (images, fonts, META-INF/container.xml, SVG, etc.) preserved verbatim
    const bytes = await entry.async('uint8array');
    outZip.file(name, bytes, { compression: 'DEFLATE' });
  }

  // Write additive CSS only if source EPUB didn't have vertical CSS (or switching to horizontal)
  if (addonCssFullPath && addonCssRelHref) {
    const cssText = generateVerticalStylesheet(options, true);
    outZip.file(addonCssFullPath, cssText, { compression: 'DEFLATE' });
  }

  // Write replacement cover image if generated/uploaded and not overwritten in-place
  if (newCover && newCoverFullPath) {
    outZip.file(newCoverFullPath, newCover.bytes, { compression: 'DEFLATE' });
  }

  // Convert text inside OPF description/subject if any, then apply Kindle OPF recipe
  processedOpfXml = processedOpfXml.replace(
    /(<dc:(?:description|subject)\b[^>]*>)([\s\S]*?)(<\/dc:(?:description|subject)>)/gi,
    (_m, open: string, inner: string, close: string) => {
      const conv = convertTextPipeline(decodeBasicXmlEntities(inner), cfg);
      return `${open}${escapeXml(conv.text)}${close}`;
    },
  );

  const opfApplied = applyKindleOpfRecipe({
    opfXml: processedOpfXml,
    direction: options.direction,
    kindleRecipe: options.kindleRecipe,
    language: targetLang,
    title: convertedTitle,
    author: convertedAuthor,
    publisher: options.metadata.publisher.trim() || convertTextPipeline(book.publisher, cfg).text,
    ensureCssItem: addonCssRelHref ? { id: 'kindle-addon-css', href: addonCssRelHref } : undefined,
    coverImage:
      newCover && newCoverRelHref
        ? { id: 'cover-image-generated', href: newCoverRelHref, mediaType: newCover.mediaType }
        : undefined,
    allowedSpineIdrefs,
  });

  outZip.file(epubInfo.opfPath, opfApplied.opfXml, { compression: 'DEFLATE' });

  checkAbort?.();
  onProgress?.(88, '正在封裝 EPUB 與執行 Kindle 配方校驗…');
  await yieldToEventLoop();

  const blob = await outZip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
  });

  const cssSummary = buildCssSummaryText(book, options, keepExistingVerticalCssUntouched);
  const kindleReport = buildKindleVerificationReport({
    options,
    opfXml: opfApplied.opfXml,
    hasVerticalCssInOutput: isVertical,
    cssUntouchedFromSource: keepExistingVerticalCssUntouched,
    cssSummary,
  });

  onProgress?.(100, '轉換完成！');

  return {
    blob,
    outputFileName,
    mimeType: 'application/epub+zip',
    stats: {
      chapterCount: effectiveChapters.length,
      totalChars,
      changedChars,
      punctuationFixes,
      customDictHits,
      imageCount: epubInfo.imageCount,
    },
    kindleReport,
    generatedOpfXml: opfApplied.opfXml,
    generatedCssSummary: cssSummary,
  };
}

async function buildNewEpubFromTxt(
  book: LoadedBook,
  options: ConversionOptions,
  cfg: TextConvertConfig,
  convertedTitle: string,
  convertedAuthor: string,
  outputFileName: string,
  onProgress?: (percent: number, message: string) => void,
  checkAbort?: () => void,
): Promise<ConversionResult> {
  const chapters = getEffectiveChapters(book, options);
  const outZip = new JSZip();

  // EPUB spec: uncompressed mimetype FIRST
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  outZip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`,
    { compression: 'DEFLATE' },
  );

  const targetLang =
    options.direction === 'vertical' &&
    options.kindleRecipe.enabled &&
    options.kindleRecipe.setLanguageZhHant
      ? 'zh-hant'
      : options.metadata.language.trim() || 'zh-hant';

  const cssText = generateVerticalStylesheet(options, false);
  outZip.file('OEBPS/styles.css', cssText, { compression: 'DEFLATE' });

  const coverAsset = await resolveCoverAsset(book, convertedTitle, convertedAuthor, options);
  const hasCover = Boolean(coverAsset);
  if (coverAsset) {
    outZip.file(`OEBPS/images/cover.${coverAsset.extension}`, coverAsset.bytes, {
      compression: 'DEFLATE',
    });
    outZip.file(
      'OEBPS/cover.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${targetLang}" lang="${targetLang}">
<head>
  <meta charset="UTF-8"/>
  <title>封面</title>
  <style type="text/css">
    html, body { margin: 0; padding: 0; height: 100%; text-align: center; }
    img { max-width: 100%; max-height: 100%; object-fit: contain; }
  </style>
</head>
<body>
  <div style="text-align:center;">
    <img src="images/cover.${coverAsset.extension}" alt="${escapeXml(convertedTitle)}"/>
  </div>
</body>
</html>
`,
      { compression: 'DEFLATE' },
    );
  }

  let totalChars = 0;
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  const chapterMeta: Array<{ id: string; href: string; title: string }> = [];

  for (let i = 0; i < chapters.length; i += 1) {
    checkAbort?.();
    const ch = chapters[i];
    if (i % 5 === 0 || i === chapters.length - 1) {
      onProgress?.(
        12 + Math.round(((i + 1) / chapters.length) * 68),
        `排版章節 (${i + 1}/${chapters.length})…`,
      );
      await yieldToEventLoop();
    }

    const convTitleRes = convertTextPipeline(ch.title, cfg);
    const convBodyRes = convertTextPipeline(ch.text, cfg);
    totalChars += ch.text.length;
    changedChars += convTitleRes.changedChars + convBodyRes.changedChars;
    punctuationFixes += convTitleRes.punctuationFixes + convBodyRes.punctuationFixes;
    customDictHits += convTitleRes.customDictHits + convBodyRes.customDictHits;

    const id = `ch${String(i + 1).padStart(3, '0')}`;
    const href = `${id}.xhtml`;
    chapterMeta.push({ id, href, title: convTitleRes.text });

    const paragraphs = convBodyRes.text
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        let escaped = escapeXml(p);
        if (options.direction === 'vertical' && options.layout.tateChuYoko) {
          escaped = escaped.replace(
            /(?<![0-9A-Za-z])(\d{2})(?![0-9A-Za-z])/g,
            '<span class="tcy">$1</span>',
          );
        }
        return `    <p>${escaped}</p>`;
      });

    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${targetLang}" lang="${targetLang}">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(convTitleRes.text)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <section>
    <h1>${escapeXml(convTitleRes.text)}</h1>
${paragraphs.join('\n')}
  </section>
</body>
</html>
`;
    outZip.file(`OEBPS/${href}`, xhtml, { compression: 'DEFLATE' });
  }

  const uuid = `urn:uuid:${generatePseudoUuid()}`;

  // EPUB 3 nav.xhtml
  const navItems = chapterMeta
    .map((c) => `      <li><a href="${escapeXml(c.href)}">${escapeXml(c.title)}</a></li>`)
    .join('\n');
  outZip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${targetLang}" lang="${targetLang}">
<head>
  <meta charset="UTF-8"/>
  <title>目錄</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目錄</h1>
    <ol>
${navItems}
    </ol>
  </nav>
</body>
</html>
`,
    { compression: 'DEFLATE' },
  );

  // EPUB 2 toc.ncx (for broad Kindle compatibility)
  const navPoints = chapterMeta
    .map(
      (c, i) => `    <navPoint id="navPoint-${i + 1}" playOrder="${i + 1}">
      <navLabel><text>${escapeXml(c.title)}</text></navLabel>
      <content src="${escapeXml(c.href)}"/>
    </navPoint>`,
    )
    .join('\n');

  outZip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(uuid)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(convertedTitle)}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`,
    { compression: 'DEFLATE' },
  );

  // Build OPF and run it through the exact Kindle OPF Recipe
  const rawOpf = buildFreshOpfSkeleton({
    uuid,
    title: convertedTitle,
    author: convertedAuthor,
    publisher: options.metadata.publisher.trim() || '繁字工房',
    language: targetLang,
    chapters: chapterMeta,
    hasCover,
    coverExt: coverAsset?.extension ?? 'jpg',
    coverMime: coverAsset?.mediaType ?? 'image/jpeg',
  });

  const opfApplied = applyKindleOpfRecipe({
    opfXml: rawOpf,
    direction: options.direction,
    kindleRecipe: options.kindleRecipe,
    language: targetLang,
    title: convertedTitle,
    author: convertedAuthor,
    publisher: options.metadata.publisher.trim() || '繁字工房',
  });

  outZip.file('OEBPS/content.opf', opfApplied.opfXml, { compression: 'DEFLATE' });

  checkAbort?.();
  onProgress?.(90, '正在封裝 EPUB 與執行 Kindle 配方校驗…');
  await yieldToEventLoop();

  const blob = await outZip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
  });

  const cssSummary = buildCssSummaryText(book, options, false);
  const kindleReport = buildKindleVerificationReport({
    options,
    opfXml: opfApplied.opfXml,
    hasVerticalCssInOutput: options.direction === 'vertical',
    cssUntouchedFromSource: false,
    cssSummary,
  });

  onProgress?.(100, '轉換完成！');

  return {
    blob,
    outputFileName,
    mimeType: 'application/epub+zip',
    stats: {
      chapterCount: chapters.length,
      totalChars,
      changedChars,
      punctuationFixes,
      customDictHits,
      imageCount: hasCover ? 1 : 0,
    },
    kindleReport,
    generatedOpfXml: opfApplied.opfXml,
    generatedCssSummary: cssSummary,
  };
}

async function exportAsTxt(
  book: LoadedBook,
  options: ConversionOptions,
  cfg: TextConvertConfig,
  convertedTitle: string,
  convertedAuthor: string,
  outputFileName: string,
  onProgress?: (percent: number, message: string) => void,
  checkAbort?: () => void,
): Promise<ConversionResult> {
  const chapters = getEffectiveChapters(book, options);
  const blocks: string[] = [];

  if (convertedTitle) blocks.push(convertedTitle);
  if (convertedAuthor) blocks.push(`作者：${convertedAuthor}`);
  if (blocks.length) blocks.push('');

  let totalChars = 0;
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  for (let i = 0; i < chapters.length; i += 1) {
    checkAbort?.();
    const ch = chapters[i];
    const t = convertTextPipeline(ch.title, cfg);
    const b = convertTextPipeline(ch.text, cfg);
    totalChars += ch.text.length;
    changedChars += t.changedChars + b.changedChars;
    punctuationFixes += t.punctuationFixes + b.punctuationFixes;
    customDictHits += t.customDictHits + b.customDictHits;

    blocks.push(t.text);
    blocks.push('');
    blocks.push(b.text);
    blocks.push('');
    if (i % 5 === 0 || i === chapters.length - 1) {
      onProgress?.(
        15 + Math.round(((i + 1) / chapters.length) * 80),
        `轉換章節 (${i + 1}/${chapters.length})…`,
      );
      await yieldToEventLoop();
    }
  }

  const content = blocks.join('\n').trim() + '\n';
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  onProgress?.(100, '轉換完成！');

  return {
    blob,
    outputFileName,
    mimeType: 'text/plain;charset=utf-8',
    stats: {
      chapterCount: chapters.length,
      totalChars,
      changedChars,
      punctuationFixes,
      customDictHits,
      imageCount: 0,
    },
  };
}

async function exportAsPrintablePdfHtml(
  book: LoadedBook,
  options: ConversionOptions,
  cfg: TextConvertConfig,
  convertedTitle: string,
  convertedAuthor: string,
  outputFileName: string,
  onProgress?: (percent: number, message: string) => void,
  checkAbort?: () => void,
): Promise<ConversionResult> {
  const chapters = getEffectiveChapters(book, options);
  const isVertical = options.direction === 'vertical';
  const pageDims: Record<ConversionOptions['layout']['pageSize'], string> = {
    a5: '148mm 210mm',
    a4: '210mm 297mm',
    b6: '128mm 182mm',
    '6inch': '90mm 122mm',
  };

  let totalChars = 0;
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  const sections: string[] = [];
  for (let i = 0; i < chapters.length; i += 1) {
    checkAbort?.();
    const ch = chapters[i];
    const t = convertTextPipeline(ch.title, cfg);
    const b = convertTextPipeline(ch.text, cfg);
    totalChars += ch.text.length;
    changedChars += t.changedChars + b.changedChars;
    punctuationFixes += t.punctuationFixes + b.punctuationFixes;
    customDictHits += t.customDictHits + b.customDictHits;

    const paras = b.text
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${escapeXml(p)}</p>`)
      .join('\n');

    sections.push(`<section class="chapter"><h2>${escapeXml(t.text)}</h2>\n${paras}\n</section>`);
    if (i % 5 === 0 || i === chapters.length - 1) {
      onProgress?.(
        15 + Math.round(((i + 1) / chapters.length) * 80),
        `產生列印排版 (${i + 1}/${chapters.length})…`,
      );
      await yieldToEventLoop();
    }
  }

  const html = `<!DOCTYPE html>
<html lang="zh-hant">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(convertedTitle)}</title>
  <style>
    @page { size: ${pageDims[options.layout.pageSize]}; margin: ${options.layout.pageMarginMm}mm; }
    html {
      writing-mode: ${isVertical ? 'vertical-rl' : 'horizontal-tb'};
      font-family: "Noto Serif TC", "Source Han Serif TC", "Songti TC", serif;
      font-size: 11pt;
      line-height: ${options.layout.lineHeight};
      color: #1c1f1c;
      background: #faf9f5;
    }
    body { margin: 0; padding: 1.5rem; }
    .book-title { text-align: center; break-after: page; padding: 2rem; }
    .chapter { break-before: page; }
    h1 { font-size: 1.8em; }
    h2 { font-size: 1.3em; margin: ${isVertical ? '0 0 0 1.2em' : '1.2em 0 0.8em 0'}; }
    p { text-indent: ${options.layout.textIndentEm}em; margin: ${isVertical ? `0 0 0 ${options.layout.paragraphSpacingEm}em` : `0 0 ${options.layout.paragraphSpacingEm}em 0`}; }
    @media print { body { background: #fff; padding: 0; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="book-title">
    <h1>${escapeXml(convertedTitle)}</h1>
    ${convertedAuthor ? `<p style="text-indent:0;">${escapeXml(convertedAuthor)}</p>` : ''}
  </div>
  ${sections.join('\n')}
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  onProgress?.(100, '已產生可列印 PDF 版面！');

  return {
    blob,
    outputFileName,
    mimeType: 'text/html;charset=utf-8',
    printableHtml: html,
    stats: {
      chapterCount: chapters.length,
      totalChars,
      changedChars,
      punctuationFixes,
      customDictHits,
      imageCount: 0,
    },
  };
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'converted_book';
}

function generatePseudoUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
