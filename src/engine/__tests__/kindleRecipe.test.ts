import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  convertTaiwanPunctuation,
  convertTextPipeline,
  parseCustomDictionary,
  parseTxtIntoChapters,
  scanAmbiguousCharacters,
} from '../converter.ts';
import {
  convertBook,
  convertXmlTextNodes,
  loadEpubFromBuffer,
  loadTxtFromBuffer,
} from '../epubProcessor.ts';
import { detectExistingVerticalCss, inspectOpfXml } from '../kindleRecipe.ts';
import { SAMPLE_TXT_CONTENT } from '../sampleBook.ts';
import type { ConversionOptions } from '../../types.ts';

function defaultOptions(overrides: Partial<ConversionOptions> = {}): ConversionOptions {
  return {
    convertToTraditional: true,
    useTaiwanPhrases: true,
    convertTaiwanPunctuation: true,
    fixLineBreaksAndChapters: true,
    outputFormat: 'epub',
    direction: 'vertical',
    kindleRecipe: {
      enabled: true,
      keepSpineRtl: true,
      addHorizontalRlMeta: true,
      setLanguageZhHant: true,
      keepVerticalCssUntouched: true,
    },
    punctuation: {
      convertQuotes: true,
      normalizeEllipsisAndDash: true,
      convertHalfwidthInCjk: true,
      trimExtraSpaces: true,
    },
    layout: {
      chapterStart: 1,
      chapterEnd: null,
      useCustomTypography: false,
      lineHeight: 1.75,
      paragraphSpacingEm: 0,
      pageMarginMm: 14,
      pageSize: 'a5',
      textIndentEm: 2,
      tateChuYoko: true,
    },
    metadata: {
      title: '',
      author: '',
      publisher: '',
      language: 'zh-hant',
    },
    customDictionaryText: '',
    coverMode: 'keep',
    coverTheme: 'xuan',
    uploadedCoverDataUrl: null,
    uploadedCoverMime: null,
    ...overrides,
  };
}

async function createTestEpubBuffer(params: {
  verticalCss: boolean;
  originalCssContent: string;
  originalLang: string;
  originalSpineDir: string;
  originalWritingModeMeta?: string;
}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );
  zip.file('OEBPS/styles/book.css', params.originalCssContent);
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${params.originalLang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:test-book</dc:identifier>
    <dc:title>软件与视频测试</dc:title>
    <dc:creator>范先生</dc:creator>
    <dc:language>${params.originalLang}</dc:language>
    ${
      params.originalWritingModeMeta
        ? `<meta name="primary-writing-mode" content="${params.originalWritingModeMeta}"/>`
        : ''
    }
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx" page-progression-direction="${params.originalSpineDir}">
    <itemref idref="ch1"/>
  </spine>
</package>`,
  );
  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <docTitle><text>软件与视频测试</text></docTitle>
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>第一章 互联网笔记</text></navLabel>
      <content src="text/ch1.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`,
  );
  zip.file(
    'OEBPS/text/ch1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${params.originalLang}" lang="${params.originalLang}">
<head>
  <meta charset="UTF-8"/>
  <title>第一章 互联网笔记</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第一章 互联网笔记</h1>
  <p>“软件和视频都在互联网上，‘干面’真好吃...”他说，don’t forget 24 hours!</p>
</body>
</html>`,
  );

  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('OpenCC + Taiwan punctuation + custom dictionary', () => {
  it('converts Simplified Chinese to Taiwan Traditional phrases and punctuation cleanly', () => {
    const res = convertTextPipeline('“软件和互联网视频真方便...”', {
      convertToTraditional: true,
      useTaiwanPhrases: true,
      convertTaiwanPunctuation: true,
      punctuation: {
        convertQuotes: true,
        normalizeEllipsisAndDash: true,
        convertHalfwidthInCjk: true,
        trimExtraSpaces: true,
      },
      customDict: [],
    });

    expect(res.text).toBe('「軟體和網際網路影片真方便……」');
    expect(res.changedChars).toBeGreaterThan(0);
    expect(res.punctuationFixes).toBeGreaterThan(0);
  });

  it('preserves English apostrophes while converting Chinese nested quotes', () => {
    const res = convertTaiwanPunctuation('“他说‘你好’，don’t worry!”', {
      convertQuotes: true,
      normalizeEllipsisAndDash: true,
      convertHalfwidthInCjk: true,
      trimExtraSpaces: true,
    });
    expect(res.text).toBe('「他说『你好』，don’t worry!」');
  });

  it('applies custom dictionary overrides and detects ambiguous characters', () => {
    const dict = parseCustomDictionary('范闲>范閑\n# comment\n干面>乾麵');
    const conv = convertTextPipeline('范闲吃了一碗干面', {
      convertToTraditional: true,
      useTaiwanPhrases: true,
      convertTaiwanPunctuation: false,
      punctuation: {
        convertQuotes: false,
        normalizeEllipsisAndDash: false,
        convertHalfwidthInCjk: false,
        trimExtraSpaces: false,
      },
      customDict: dict,
    });
    expect(conv.text).toContain('乾麵');

    const amb = scanAmbiguousCharacters([
      { title: '第一章', originalText: '头发干面后里', convertedText: '頭髮乾麵後裡' },
    ]);
    expect(amb.map((a) => a.simplified)).toEqual(expect.arrayContaining(['干', '发', '面', '后', '里']));
  });
});

describe('Kindle Vertical EPUB Recipe (spine rtl + horizontal-rl meta + zh-hant + untouched CSS)', () => {
  it('preserves original vertical CSS byte-for-byte while applying spine rtl, horizontal-rl meta, and zh-hant on an existing vertical EPUB', async () => {
    const originalCss = `/* Custom original vertical stylesheet */\nhtml {\n  writing-mode: vertical-rl;\n  -epub-writing-mode: vertical-rl;\n  -webkit-writing-mode: vertical-rl;\n}\np { text-indent: 2em; color: #111; }\n`;

    const buf = await createTestEpubBuffer({
      verticalCss: true,
      originalCssContent: originalCss,
      originalLang: 'zh-CN',
      originalSpineDir: 'rtl',
      originalWritingModeMeta: 'vertical-rl',
    });

    const loaded = await loadEpubFromBuffer(buf, 'sample_vertical.epub');
    expect(loaded.epubInfo?.hasExistingVerticalCss).toBe(true);

    const result = await convertBook(loaded, defaultOptions());
    expect(result.kindleReport?.allPassed).toBe(true);

    // Inspect the actual output EPUB zip
    const outArrayBuf = await result.blob.arrayBuffer();
    const outZip = await JSZip.loadAsync(outArrayBuf);

    // 1. Check mimetype exists and is exact
    const mimetype = await outZip.file('mimetype')?.async('string');
    expect(mimetype).toBe('application/epub+zip');

    // 2. Check content.opf against all 3 OPF rules of the Kindle recipe
    const outOpf = await outZip.file('OEBPS/content.opf')!.async('string');
    const parsedOpf = inspectOpfXml(outOpf);

    // Rule 1: spine 保留 rtl
    expect(parsedOpf.spineDirection).toBe('rtl');
    expect(outOpf).toMatch(/<spine\b[^>]*page-progression-direction="rtl"/);

    // Rule 2: 加 horizontal-rl meta (and NO leftover vertical-rl meta)
    expect(parsedOpf.primaryWritingMode).toBe('horizontal-rl');
    expect(outOpf).toContain('<meta name="primary-writing-mode" content="horizontal-rl"/>');
    expect(outOpf).not.toContain('content="vertical-rl"');

    // Rule 3: 語言 zh-hant
    expect(parsedOpf.language).toBe('zh-hant');
    expect(outOpf).toContain('<dc:language>zh-hant</dc:language>');
    expect(parsedOpf.title).toBe('軟體與影片測試');

    // Rule 4: CSS 直排不動 — original CSS is byte-for-byte untouched AND no addon vertical CSS injected
    const outCss = await outZip.file('OEBPS/styles/book.css')!.async('string');
    expect(outCss).toBe(originalCss);
    expect(outZip.file('OEBPS/styles/kindle-vertical.css')).toBeNull();

    // Check XHTML chapter converted text & language updated to zh-hant
    const outCh1 = await outZip.file('OEBPS/text/ch1.xhtml')!.async('string');
    expect(outCh1).toContain('lang="zh-hant"');
    expect(outCh1).toContain('xml:lang="zh-hant"');
    expect(outCh1).toContain('第一章 網際網路筆記');
    expect(outCh1).toContain('「軟體和影片都在網際網路上，『乾麵』真好吃……」');
    expect(outCh1).toContain('don’t forget');

    // Check NCX TOC converted
    const outNcx = await outZip.file('OEBPS/toc.ncx')!.async('string');
    expect(outNcx).toContain('第一章 網際網路筆記');
  });

  it('adds vertical CSS without touching existing styles when converting a horizontal EPUB to Kindle vertical', async () => {
    const horizontalCss = `body { margin: 1em; }\np { line-height: 1.6; }\n`;
    const buf = await createTestEpubBuffer({
      verticalCss: false,
      originalCssContent: horizontalCss,
      originalLang: 'zh-Hans',
      originalSpineDir: 'ltr',
    });

    const loaded = await loadEpubFromBuffer(buf, 'horizontal_book.epub');
    expect(loaded.epubInfo?.hasExistingVerticalCss).toBe(false);

    const result = await convertBook(loaded, defaultOptions());
    const outZip = await JSZip.loadAsync(await result.blob.arrayBuffer());

    const outOpf = await outZip.file('OEBPS/content.opf')!.async('string');
    const parsedOpf = inspectOpfXml(outOpf);

    expect(parsedOpf.spineDirection).toBe('rtl');
    expect(parsedOpf.primaryWritingMode).toBe('horizontal-rl');
    expect(parsedOpf.language).toBe('zh-hant');

    // Original CSS untouched + additive vertical CSS created and linked
    expect(await outZip.file('OEBPS/styles/book.css')!.async('string')).toBe(horizontalCss);
    const addonCss = await outZip.file('OEBPS/styles/kindle-vertical.css')!.async('string');
    expect(addonCss).toContain('writing-mode: vertical-rl;');

    const outCh1 = await outZip.file('OEBPS/text/ch1.xhtml')!.async('string');
    expect(outCh1).toContain('kindle-vertical.css');
  });

  it('builds a valid Kindle vertical EPUB from Simplified TXT with chapter detection', async () => {
    const txtBytes = new TextEncoder().encode(SAMPLE_TXT_CONTENT);
    const loaded = loadTxtFromBuffer(txtBytes.buffer, '墨香书屋笔记.txt');
    const parsedChapters = parseTxtIntoChapters(SAMPLE_TXT_CONTENT, '墨香书屋笔记', true);
    expect(parsedChapters.chapters.length).toBe(3);

    const result = await convertBook(loaded, defaultOptions({ coverMode: 'auto' }));
    expect(result.kindleReport?.allPassed).toBe(true);

    const outZip = await JSZip.loadAsync(await result.blob.arrayBuffer());
    const outOpf = await outZip.file('OEBPS/content.opf')!.async('string');
    const parsedOpf = inspectOpfXml(outOpf);

    expect(parsedOpf.spineDirection).toBe('rtl');
    expect(parsedOpf.primaryWritingMode).toBe('horizontal-rl');
    expect(parsedOpf.language).toBe('zh-hant');

    const css = await outZip.file('OEBPS/styles.css')!.async('string');
    expect(css).toContain('writing-mode: vertical-rl;');
    expect(css).toContain('-epub-writing-mode: vertical-rl;');

    const ch1 = await outZip.file('OEBPS/ch001.xhtml')!.async('string');
    expect(ch1).toContain('xml:lang="zh-hant"');
    expect(ch1).toContain('軟體');
    expect(ch1).toContain('「外頭雨這麼大');
  });

  it('supports both Simplified (pre-OpenCC) and Traditional (post-OpenCC) custom dictionary rules', () => {
    const dict = parseCustomDictionary('范闲>范閑\n头发>頭毛\n網際網路>互聯網');
    const conv = convertTextPipeline('范闲在互联网上聊头发', {
      convertToTraditional: true,
      useTaiwanPhrases: true,
      convertTaiwanPunctuation: false,
      punctuation: {
        convertQuotes: false,
        normalizeEllipsisAndDash: false,
        convertHalfwidthInCjk: false,
        trimExtraSpaces: false,
      },
      customDict: dict,
    });
    expect(conv.text).toBe('范閑在互聯網上聊頭毛');
    expect(conv.customDictHits).toBe(3);
  });

  it('keeps ambiguous character examples aligned even after length-changing phrase conversions', () => {
    const longPrefix = '互联网笔记本电脑软件视频信息'.repeat(10);
    const orig = `${longPrefix}他突然发现头发上有干面。`;
    const cfg = {
      convertToTraditional: true,
      useTaiwanPhrases: true,
      convertTaiwanPunctuation: true,
      punctuation: {
        convertQuotes: true,
        normalizeEllipsisAndDash: true,
        convertHalfwidthInCjk: true,
        trimExtraSpaces: true,
      },
      customDict: [],
    };
    const amb = scanAmbiguousCharacters(
      [{ title: '測試章', originalText: orig }],
      (snippet) => convertTextPipeline(snippet, cfg).text,
    );
    const gan = amb.find((a) => a.simplified === '干');
    expect(gan).toBeDefined();
    expect(gan!.examples[0].before).toContain('干面');
    expect(gan!.examples[0].after).toContain('乾麵');
  });

  it('ignores commented-out vertical-rl in CSS detection and never injects tcy into <title> or <code>', () => {
    const commentedCss = new Map([['styles.css', '/* writing-mode: vertical-rl; */\nbody { margin: 0; }']]);
    expect(detectExistingVerticalCss(commentedCss, new Map()).hasVerticalCss).toBe(false);

    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head><title>第24章 软件</title></head>
<body><p>第24章 <code>12</code></p></body>
</html>`;

    const res = convertXmlTextNodes(
      xhtml,
      {
        convertToTraditional: true,
        useTaiwanPhrases: true,
        convertTaiwanPunctuation: false,
        punctuation: {
          convertQuotes: false,
          normalizeEllipsisAndDash: false,
          convertHalfwidthInCjk: false,
          trimExtraSpaces: false,
        },
        customDict: [],
      },
      { targetLanguage: 'zh-hant', wrapTateChuYoko: true },
    );

    expect(res.xml).toContain('<title>第24章 軟體</title>');
    expect(res.xml).toContain('<code>12</code>');
    expect(res.xml).toContain('<p>第<span class="tcy">24</span>章');
  });

  it('does not inject undefined .tcy spans when source EPUB vertical CSS is kept untouched', async () => {
    const originalCss = `html { writing-mode: vertical-rl; }\n`;
    const buf = await createTestEpubBuffer({
      verticalCss: true,
      originalCssContent: originalCss,
      originalLang: 'zh-CN',
      originalSpineDir: 'rtl',
    });
    const loaded = await loadEpubFromBuffer(buf, 'vertical_keep_css.epub');
    const result = await convertBook(loaded, defaultOptions());
    const outZip = await JSZip.loadAsync(await result.blob.arrayBuffer());
    const outCh1 = await outZip.file('OEBPS/text/ch1.xhtml')!.async('string');

    expect(outCh1).toContain('24 hours');
    expect(outCh1).not.toContain('<span class="tcy">');
  });
});

