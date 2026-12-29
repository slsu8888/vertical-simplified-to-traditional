import type {
  ConversionOptions,
  KindleCheckItem,
  KindleRecipeOptions,
  KindleVerificationReport,
  LayoutDirection,
} from '../types.ts';

export const VERTICAL_CSS_REGEX =
  /(?:^|[\s;{])(?:-epub-|-webkit-)?writing-mode\s*:\s*vertical-rl\b/i;

export interface OpfRecipeInput {
  opfXml: string;
  direction: LayoutDirection;
  kindleRecipe: KindleRecipeOptions;
  language?: string;
  title?: string;
  author?: string;
  publisher?: string;
  /** Optional new stylesheet manifest entry to ensure in OPF */
  ensureCssItem?: { id: string; href: string };
  /** Optional cover image item to add/replace */
  coverImage?: { id: string; href: string; mediaType: string };
  /** Optional set of chapter idrefs to keep in <spine> when chapter range is trimmed */
  allowedSpineIdrefs?: Set<string>;
}

export interface OpfRecipeOutput {
  opfXml: string;
  spineDirection: string;
  primaryWritingMode: string | null;
  language: string;
}

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Inspect existing OPF XML for spine direction, primary-writing-mode meta, and dc:language.
 */
export function inspectOpfXml(opfXml: string): {
  spineDirection: string | null;
  primaryWritingMode: string | null;
  language: string | null;
  title: string | null;
  author: string | null;
  publisher: string | null;
} {
  const spineMatch = opfXml.match(/<spine\b([^>]*)>/i);
  let spineDirection: string | null = null;
  if (spineMatch) {
    const dirMatch = spineMatch[1].match(/\bpage-progression-direction\s*=\s*["']([^"']+)["']/i);
    if (dirMatch) spineDirection = dirMatch[1].trim().toLowerCase();
  }

  let primaryWritingMode: string | null = null;
  const metaNameFirst = opfXml.match(
    /<meta\b[^>]*\bname\s*=\s*["']primary-writing-mode["'][^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\/?>/i,
  );
  const metaContentFirst = opfXml.match(
    /<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']primary-writing-mode["'][^>]*\/?>/i,
  );
  const metaProp = opfXml.match(
    /<meta\b[^>]*\bproperty\s*=\s*["']primary-writing-mode["'][^>]*>([^<]+)<\/meta>/i,
  );
  if (metaNameFirst) primaryWritingMode = metaNameFirst[1].trim().toLowerCase();
  else if (metaContentFirst) primaryWritingMode = metaContentFirst[1].trim().toLowerCase();
  else if (metaProp) primaryWritingMode = metaProp[1].trim().toLowerCase();

  const langMatch = opfXml.match(/<dc:language\b[^>]*>([^<]+)<\/dc:language>/i);
  const language = langMatch ? langMatch[1].trim() : null;

  const titleMatch = opfXml.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i);
  const title = titleMatch ? decodeBasicXmlEntities(titleMatch[1].trim()) : null;

  const authorMatch = opfXml.match(/<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/i);
  const author = authorMatch ? decodeBasicXmlEntities(authorMatch[1].trim()) : null;

  const pubMatch = opfXml.match(/<dc:publisher\b[^>]*>([\s\S]*?)<\/dc:publisher>/i);
  const publisher = pubMatch ? decodeBasicXmlEntities(pubMatch[1].trim()) : null;

  return {
    spineDirection,
    primaryWritingMode,
    language,
    title,
    author,
    publisher,
  };
}

export function decodeBasicXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Inspect stylesheets and XHTML <style>/inline styles (ignoring CSS comments)
 * to check if vertical-rl CSS already exists.
 */
export function detectExistingVerticalCss(
  cssFiles: Map<string, string>,
  xhtmlFiles: Map<string, string>,
): { hasVerticalCss: boolean; matchedFiles: string[] } {
  const matchedFiles: string[] = [];

  for (const [path, content] of cssFiles.entries()) {
    if (VERTICAL_CSS_REGEX.test(stripCssComments(content))) {
      matchedFiles.push(path);
    }
  }

  for (const [path, content] of xhtmlFiles.entries()) {
    const styleBlocks = content.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? [];
    const hasInStyle = styleBlocks.some((block) => VERTICAL_CSS_REGEX.test(stripCssComments(block)));
    const hasInline = /style\s*=\s*["'][^"']*writing-mode\s*:\s*vertical-rl/i.test(content);
    if (hasInStyle || hasInline) {
      matchedFiles.push(path);
    }
  }

  return {
    hasVerticalCss: matchedFiles.length > 0,
    matchedFiles,
  };
}

/**
 * Apply the Kindle Vertical EPUB Recipe to content.opf:
 * 1. spine 保留 rtl (`<spine ... page-progression-direction="rtl">`)
 * 2. 加 horizontal-rl meta (`<meta name="primary-writing-mode" content="horizontal-rl"/>`)
 * 3. 語言 zh-hant (`<dc:language>zh-hant</dc:language>` + package xml:lang)
 * (Rule 4 — CSS 直排不動 — is handled at stylesheet level in epubProcessor.ts)
 */
export function applyKindleOpfRecipe(input: OpfRecipeInput): OpfRecipeOutput {
  let opf = input.opfXml;
  const isVertical = input.direction === 'vertical';
  const useKindle = isVertical && input.kindleRecipe.enabled;
  const isEpub3 = /<package\b[^>]*\bversion\s*=\s*["']3/i.test(opf);

  // 1. Determine target language
  const targetLang =
    useKindle && input.kindleRecipe.setLanguageZhHant
      ? 'zh-hant'
      : input.language?.trim() || 'zh-hant';

  // Update or add xml:lang on <package>
  opf = opf.replace(/<package\b([^>]*)>/i, (_full, attrs: string) => {
    if (/\bxml:lang\s*=\s*["'][^"']*["']/i.test(attrs)) {
      const updated = attrs.replace(
        /\bxml:lang\s*=\s*["'][^"']*["']/i,
        `xml:lang="${escapeXml(targetLang)}"`,
      );
      return `<package${updated}>`;
    }
    return `<package${attrs} xml:lang="${escapeXml(targetLang)}">`;
  });

  // Update or insert <dc:language>
  if (/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i.test(opf)) {
    let replacedFirst = false;
    opf = opf.replace(
      /([ \t]*)<dc:language\b([^>]*)>[\s\S]*?<\/dc:language>(\r?\n?)/gi,
      (match, indent: string, attrs: string, nl: string) => {
        if (!replacedFirst) {
          replacedFirst = true;
          return `${indent}<dc:language${attrs}>${escapeXml(targetLang)}</dc:language>${nl}`;
        }
        // Remove duplicate conflicting Chinese language declarations cleanly (including newline)
        if (/zh/i.test(match)) {
          return '';
        }
        return match;
      },
    );
  } else {
    opf = insertIntoMetadata(opf, `    <dc:language>${escapeXml(targetLang)}</dc:language>`);
  }

  // Update title / author / publisher if provided
  if (input.title && input.title.trim()) {
    const safeTitle = escapeXml(input.title.trim());
    if (/<dc:title\b[^>]*>[\s\S]*?<\/dc:title>/i.test(opf)) {
      let done = false;
      opf = opf.replace(/<dc:title\b([^>]*)>[\s\S]*?<\/dc:title>/gi, (m, attrs: string) => {
        if (!done) {
          done = true;
          return `<dc:title${attrs}>${safeTitle}</dc:title>`;
        }
        return m;
      });
    } else {
      opf = insertIntoMetadata(opf, `    <dc:title>${safeTitle}</dc:title>`);
    }
  }

  if (input.author && input.author.trim()) {
    const safeAuthor = escapeXml(input.author.trim());
    if (/<dc:creator\b[^>]*>[\s\S]*?<\/dc:creator>/i.test(opf)) {
      let done = false;
      opf = opf.replace(/<dc:creator\b([^>]*)>[\s\S]*?<\/dc:creator>/gi, (m, attrs: string) => {
        if (!done) {
          done = true;
          return `<dc:creator${attrs}>${safeAuthor}</dc:creator>`;
        }
        return m;
      });
    } else {
      opf = insertIntoMetadata(opf, `    <dc:creator>${safeAuthor}</dc:creator>`);
    }
  }

  if (input.publisher && input.publisher.trim()) {
    const safePub = escapeXml(input.publisher.trim());
    if (/<dc:publisher\b[^>]*>[\s\S]*?<\/dc:publisher>/i.test(opf)) {
      let done = false;
      opf = opf.replace(/<dc:publisher\b([^>]*)>[\s\S]*?<\/dc:publisher>/gi, (m, attrs: string) => {
        if (!done) {
          done = true;
          return `<dc:publisher${attrs}>${safePub}</dc:publisher>`;
        }
        return m;
      });
    } else {
      opf = insertIntoMetadata(opf, `    <dc:publisher>${safePub}</dc:publisher>`);
    }
  }

  // 2. primary-writing-mode meta
  // Remove any pre-existing primary-writing-mode meta tags first (both EPUB 2 & EPUB 3 forms)
  opf = opf.replace(
    /[ \t]*<meta\b[^>]*\b(?:name|property)\s*=\s*["']primary-writing-mode["'][^>]*>(?:[\s\S]*?<\/meta>)?\r?\n?/gi,
    '',
  );
  opf = opf.replace(
    /[ \t]*<meta\b[^>]*\b(?:name|property)\s*=\s*["']primary-writing-mode["'][^>]*\/>\r?\n?/gi,
    '',
  );

  let targetPrimaryWritingMode: string | null = null;
  if (isVertical) {
    if (useKindle && input.kindleRecipe.addHorizontalRlMeta) {
      targetPrimaryWritingMode = 'horizontal-rl';
      opf = insertIntoMetadata(
        opf,
        `    <meta name="primary-writing-mode" content="horizontal-rl"/>`,
      );
    } else if (!useKindle) {
      targetPrimaryWritingMode = 'vertical-rl';
      opf = insertIntoMetadata(
        opf,
        `    <meta name="primary-writing-mode" content="vertical-rl"/>`,
      );
    }
  }

  // 3. Spine page-progression-direction (+ optional chapter range filtering)
  const targetSpineDir = isVertical
    ? useKindle && !input.kindleRecipe.keepSpineRtl
      ? 'ltr'
      : 'rtl'
    : 'ltr';

  opf = opf.replace(/<spine\b([^>]*)>/i, (_full, attrs: string) => {
    if (/\bpage-progression-direction\s*=\s*["'][^"']*["']/i.test(attrs)) {
      const updated = attrs.replace(
        /\bpage-progression-direction\s*=\s*["'][^"']*["']/i,
        `page-progression-direction="${targetSpineDir}"`,
      );
      return `<spine${updated}>`;
    }
    return `<spine${attrs} page-progression-direction="${targetSpineDir}">`;
  });

  if (input.allowedSpineIdrefs) {
    const allowed = input.allowedSpineIdrefs;
    opf = opf.replace(
      /(<spine\b[^>]*>)([\s\S]*?)(<\/spine>)/i,
      (_full, open: string, body: string, close: string) => {
        const filtered = body.replace(
          /[ \t]*<itemref\b[^>]*\bidref\s*=\s*["']([^"']+)["'][^>]*\/?>\r?\n?/gi,
          (line, idref: string) => (allowed.has(idref) ? line : ''),
        );
        return `${open}${filtered}${close}`;
      },
    );
  }

  // 4. Optional CSS manifest item (only when needed for originally horizontal EPUB)
  if (input.ensureCssItem) {
    const { id, href } = input.ensureCssItem;
    const hrefRegex = new RegExp(`\\bhref\\s*=\\s*["']${escapeRegex(href)}["']`, 'i');
    if (!hrefRegex.test(opf)) {
      const itemTag = `    <item id="${escapeXml(id)}" href="${escapeXml(href)}" media-type="text/css"/>`;
      opf = opf.replace(/<\/manifest>/i, `${itemTag}\n  </manifest>`);
    }
  }

  // 5. Optional cover image update in manifest + metadata
  if (input.coverImage) {
    const { id, href, mediaType } = input.coverImage;
    // Remove properties="cover-image" from any previous item
    opf = opf.replace(/\s+properties\s*=\s*["']cover-image["']/gi, '');
    // Update or remove old <meta name="cover" .../>
    opf = opf.replace(/[ \t]*<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\/>\r?\n?/gi, '');
    opf = insertIntoMetadata(opf, `    <meta name="cover" content="${escapeXml(id)}"/>`);

    // Add or update manifest item (properties="cover-image" only on EPUB 3 for EPUBCheck compliance)
    const idRegex = new RegExp(`<item\\b[^>]*\\bid\\s*=\\s*["']${escapeRegex(id)}["'][^>]*/>`, 'i');
    const propAttr = isEpub3 ? ' properties="cover-image"' : '';
    const newItemTag = `    <item id="${escapeXml(id)}" href="${escapeXml(href)}" media-type="${escapeXml(mediaType)}"${propAttr}/>`;
    if (idRegex.test(opf)) {
      opf = opf.replace(idRegex, newItemTag.trim());
    } else {
      opf = opf.replace(/<\/manifest>/i, `${newItemTag}\n  </manifest>`);
    }
  }

  return {
    opfXml: opf,
    spineDirection: targetSpineDir,
    primaryWritingMode: targetPrimaryWritingMode,
    language: targetLang,
  };
}

function insertIntoMetadata(opf: string, line: string): string {
  return opf.replace(/([ \t]*)<\/metadata>/i, `${line}\n$1</metadata>`);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Generate a human-readable & inspectable Kindle verification report
 * either from an actual generated OPF+CSS or as a live preflight preview.
 */
export function buildKindleVerificationReport(params: {
  options: ConversionOptions;
  opfXml: string;
  hasVerticalCssInOutput: boolean;
  cssUntouchedFromSource: boolean;
  cssSummary: string;
}): KindleVerificationReport {
  const { options, opfXml, hasVerticalCssInOutput, cssUntouchedFromSource, cssSummary } = params;
  const inspected = inspectOpfXml(opfXml);
  const isVertical = options.direction === 'vertical';
  const enabled = isVertical && options.kindleRecipe.enabled;

  // When Kindle recipe is enabled, all 4 rules are audited against the exact Kindle spec
  const spineExpected = isVertical ? 'rtl' : 'ltr';
  const spineActual = inspected.spineDirection ?? '(未設定)';
  const spinePassed = spineActual === spineExpected;

  const metaExpected = enabled ? 'horizontal-rl' : isVertical ? 'vertical-rl' : '(橫排不需設定)';
  const metaActual = inspected.primaryWritingMode ?? '(未設定)';
  const metaPassed = enabled
    ? metaActual === 'horizontal-rl'
    : !isVertical
      ? metaActual !== 'vertical-rl'
      : metaActual === 'vertical-rl';

  const langExpected = enabled ? 'zh-hant' : options.metadata.language || 'zh-hant';
  const langActual = inspected.language ?? '(未設定)';
  const langPassed = langActual.toLowerCase() === langExpected.toLowerCase();

  const cssPassed = isVertical ? hasVerticalCssInOutput : true;
  const cssActual = isVertical
    ? cssUntouchedFromSource
      ? '保留原書直排 CSS 不動 (vertical-rl)'
      : hasVerticalCssInOutput
        ? '已加入標準直排 CSS (writing-mode: vertical-rl)'
        : '缺少直排 CSS'
    : '橫排樣式 (horizontal-tb)';

  const items: KindleCheckItem[] = [
    {
      key: 'spine',
      label: 'spine 保留 rtl',
      expected: `page-progression-direction="${spineExpected}"`,
      actual: `page-progression-direction="${spineActual}"`,
      passed: spinePassed,
      detail: '確保 Kindle 翻頁方向維持由右向左（直排書翻頁）。',
    },
    {
      key: 'meta',
      label: '加 horizontal-rl meta',
      expected: enabled
        ? '<meta name="primary-writing-mode" content="horizontal-rl"/>'
        : metaExpected,
      actual: inspected.primaryWritingMode
        ? `<meta name="primary-writing-mode" content="${inspected.primaryWritingMode}"/>`
        : '(未設定)',
      passed: metaPassed,
      detail: 'Send to Kindle 轉檔關鍵標記，避免繁中直排在 Kindle 跑版或字型異常。',
    },
    {
      key: 'language',
      label: '語言 zh-hant',
      expected: `<dc:language>${langExpected}</dc:language>`,
      actual: `<dc:language>${langActual}</dc:language>`,
      passed: langPassed,
      detail: '明確宣告繁體中文，讓 Kindle 正確套用繁體字型與斷行規則。',
    },
    {
      key: 'css',
      label: 'CSS 直排不動',
      expected: isVertical
        ? 'writing-mode: vertical-rl（原書直排 CSS 不動）'
        : 'writing-mode: horizontal-tb',
      actual: cssActual,
      passed: cssPassed,
      detail: cssUntouchedFromSource
        ? '偵測到原書已含直排 CSS，已完整保留原樣式不做覆蓋。'
        : isVertical
          ? '原書為純文字或橫排，已補上乾淨的直排 CSS（字體／字級交由閱讀器控制）。'
          : '目前為橫排模式。',
    },
  ];

  // Extract concise OPF snippet showing <metadata> key lines and <spine>
  const opfSnippet = extractOpfKeySnippet(opfXml);

  return {
    enabled,
    direction: options.direction,
    allPassed: items.every((i) => i.passed),
    items,
    opfSnippet,
    cssSummary,
  };
}

export function extractOpfKeySnippet(opfXml: string): string {
  const lines: string[] = [];
  const pkgMatch = opfXml.match(/<package\b[^>]*>/i);
  if (pkgMatch) lines.push(pkgMatch[0]);

  lines.push('  <metadata ...>');
  const titleMatch = opfXml.match(/<dc:title\b[^>]*>[\s\S]*?<\/dc:title>/i);
  if (titleMatch) lines.push(`    ${titleMatch[0].trim()}`);

  const creatorMatch = opfXml.match(/<dc:creator\b[^>]*>[\s\S]*?<\/dc:creator>/i);
  if (creatorMatch) lines.push(`    ${creatorMatch[0].trim()}`);

  const langMatch = opfXml.match(/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i);
  if (langMatch) lines.push(`    ${langMatch[0].trim()}`);

  const modeMatch = opfXml.match(
    /<meta\b[^>]*primary-writing-mode[^>]*\/?>(?:[\s\S]*?<\/meta>)?/i,
  );
  if (modeMatch) lines.push(`    ${modeMatch[0].trim()}`);

  const coverMeta = opfXml.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\/>/i);
  if (coverMeta) lines.push(`    ${coverMeta[0].trim()}`);

  lines.push('  </metadata>');

  const spineMatch = opfXml.match(/<spine\b[^>]*>/i);
  if (spineMatch) {
    lines.push(`  ${spineMatch[0]}`);
    lines.push('    <!-- ... chapter itemrefs ... -->');
    lines.push('  </spine>');
  }
  lines.push('</package>');

  return lines.join('\n');
}
