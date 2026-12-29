import { Converter } from 'opencc-js/cn2t';
import type {
  AmbiguousExample,
  AmbiguousItem,
  ChapterData,
  CustomDictEntry,
  PunctuationOptions,
} from '../types.ts';

let cachedTwpConverter: ((text: string) => string) | null = null;
let cachedTwConverter: ((text: string) => string) | null = null;

export function getOpenCcConverter(useTaiwanPhrases: boolean): (text: string) => string {
  if (useTaiwanPhrases) {
    if (!cachedTwpConverter) {
      cachedTwpConverter = Converter({ from: 'cn', to: 'twp' });
    }
    return cachedTwpConverter;
  }
  if (!cachedTwConverter) {
    cachedTwConverter = Converter({ from: 'cn', to: 'tw' });
  }
  return cachedTwConverter;
}

export function parseCustomDictionary(raw: string): CustomDictEntry[] {
  const entries: CustomDictEntry[] = [];
  const lines = raw.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const sepIdx = line.indexOf('>');
    if (sepIdx <= 0) continue;
    const from = line.slice(0, sepIdx).trim();
    const to = line.slice(sepIdx + 1).trim();
    if (!from || from === to) continue;
    entries.push({ from, to });
  }
  // Longest source terms first to avoid partial shadowing
  entries.sort((a, b) => b.from.length - a.from.length);
  return entries;
}

export function applyCustomDictionary(
  text: string,
  entries: CustomDictEntry[],
): { text: string; hits: number } {
  if (!entries.length || !text) return { text, hits: 0 };
  let out = text;
  let hits = 0;
  for (const { from, to } of entries) {
    if (!out.includes(from)) continue;
    const parts = out.split(from);
    hits += parts.length - 1;
    out = parts.join(to);
  }
  return { text: out, hits };
}

/**
 * Protect pre-OpenCC custom dictionary matches with private-use placeholders so
 * Simplified-source rules (e.g., `范闲>范閑`) work seamlessly without being altered by OpenCC.
 */
function protectCustomDictBeforeOpenCc(
  text: string,
  entries: CustomDictEntry[],
): { text: string; tokens: Map<string, string>; hits: number } {
  const tokens = new Map<string, string>();
  if (!entries.length || !text) return { text, tokens, hits: 0 };

  let out = text;
  let hits = 0;
  let tokenIdx = 0;

  for (const { from, to } of entries) {
    if (!out.includes(from)) continue;
    const placeholder = `\uE000CD${tokenIdx}\uE001`;
    tokenIdx += 1;
    const parts = out.split(from);
    hits += parts.length - 1;
    out = parts.join(placeholder);
    tokens.set(placeholder, to);
  }

  return { text: out, tokens, hits };
}

function restoreProtectedTokens(text: string, tokens: Map<string, string>): string {
  if (tokens.size === 0) return text;
  let out = text;
  for (const [placeholder, replacement] of tokens.entries()) {
    if (out.includes(placeholder)) {
      out = out.split(placeholder).join(replacement);
    }
  }
  return out;
}

/**
 * Convert Mainland/Western quotes & punctuation to Taiwan publishing conventions
 * while carefully avoiding corruption of English words, URLs, or numbers.
 */
export function convertTaiwanPunctuation(
  input: string,
  opts: PunctuationOptions,
): { text: string; fixes: number } {
  if (!input) return { text: input, fixes: 0 };
  let text = input;
  let fixes = 0;

  const replaceCount = (pattern: RegExp, replacement: string | ((...args: string[]) => string)) => {
    const next = text.replace(pattern, (...args: unknown[]) => {
      fixes += 1;
      if (typeof replacement === 'function') {
        return replacement(...(args as string[]));
      }
      return replacement;
    });
    text = next;
  };

  if (opts.convertQuotes) {
    // Curly double quotes “ ” -> 「 」
    replaceCount(/“/g, '「');
    replaceCount(/”/g, '」');
    // Curly single quotes ‘ ’ -> 『 』 (only when not English apostrophe like don’t / it’s)
    text = text.replace(/(?<![A-Za-z])‘/g, () => {
      fixes += 1;
      return '『';
    });
    text = text.replace(/’(?![A-Za-z])/g, () => {
      fixes += 1;
      return '』';
    });
    // Corner-bracket double/single variants
    replaceCount(/〝/g, '「');
    replaceCount(/〞/g, '」');
    // Straight double quotes wrapping text containing CJK characters
    text = text.replace(/"([^"\r\n]*[\u4e00-\u9fff][^"\r\n]*)"/g, (_m, inner: string) => {
      fixes += 2;
      return `「${inner}」`;
    });
  }

  if (opts.normalizeEllipsisAndDash) {
    // Normalize 3+ ASCII dots to standard 6-dot ellipsis ……
    text = text.replace(/\.{3,6}/g, () => {
      fixes += 1;
      return '……';
    });
    text = text.replace(/…{3,}/g, () => {
      fixes += 1;
      return '……';
    });
    // Single ellipsis … between CJK -> ……
    text = text.replace(/(?<=[\u4e00-\u9fff，。！？：「」『』])…(?!…)/g, () => {
      fixes += 1;
      return '……';
    });
    // Normalize ASCII double/triple hyphens near CJK to em-dash ——
    text = text.replace(/(?<=[\u4e00-\u9fff，。！？：「」『』])-{2,4}(?=[\u4e00-\u9fff「『（])/g, () => {
      fixes += 1;
      return '——';
    });
    text = text.replace(/—{3,}/g, () => {
      fixes += 1;
      return '——';
    });
  }

  if (opts.convertHalfwidthInCjk) {
    // Only convert ASCII punctuation immediately adjacent to CJK characters
    const cjk = '[\u4e00-\u9fff「」『』《》〈〉（）]';
    const pairs: Array<[RegExp, string]> = [
      [new RegExp(`(?<=${cjk}),`, 'g'), '，'],
      [new RegExp(`(?<=${cjk})!`, 'g'), '！'],
      [new RegExp(`(?<=${cjk})\\?`, 'g'), '？'],
      [new RegExp(`(?<=${cjk});`, 'g'), '；'],
      [new RegExp(`(?<=${cjk}):(?!//)`, 'g'), '：'],
      [new RegExp(`\\((?=[^()\\r\\n]*[\u4e00-\u9fff])`, 'g'), '（'],
      [new RegExp(`(?<=[\u4e00-\u9fff][^()\\r\\n]*)\\)`, 'g'), '）'],
    ];
    for (const [regex, fullwidth] of pairs) {
      replaceCount(regex, fullwidth);
    }
  }

  if (opts.trimExtraSpaces) {
    // Remove accidental spaces between CJK characters and CJK punctuation
    text = text.replace(/([\u4e00-\u9fff])[ \t]+([，。！？；：、」』》〉）])/g, (_m, a: string, b: string) => {
      fixes += 1;
      return `${a}${b}`;
    });
    text = text.replace(/([「『《〈（])[ \t]+([\u4e00-\u9fff])/g, (_m, a: string, b: string) => {
      fixes += 1;
      return `${a}${b}`;
    });
  }

  return { text, fixes };
}

export interface TextConvertConfig {
  convertToTraditional: boolean;
  useTaiwanPhrases: boolean;
  convertTaiwanPunctuation: boolean;
  punctuation: PunctuationOptions;
  customDict: CustomDictEntry[];
}

export interface TextConvertResult {
  text: string;
  changedChars: number;
  punctuationFixes: number;
  customDictHits: number;
}

export function convertTextPipeline(input: string, cfg: TextConvertConfig): TextConvertResult {
  if (!input) {
    return { text: '', changedChars: 0, punctuationFixes: 0, customDictHits: 0 };
  }

  let current = input;
  let changedChars = 0;
  let punctuationFixes = 0;
  let customDictHits = 0;

  // Step A: Protect pre-OpenCC custom dictionary matches (supports Simplified source terms like `范闲>范閑`)
  let protectedTokens = new Map<string, string>();
  if (cfg.customDict.length > 0 && cfg.convertToTraditional) {
    const pre = protectCustomDictBeforeOpenCc(current, cfg.customDict);
    current = pre.text;
    protectedTokens = pre.tokens;
    customDictHits += pre.hits;
  }

  // Step B: OpenCC Simplified -> Traditional (Taiwan phrases or characters)
  if (cfg.convertToTraditional) {
    const converter = getOpenCcConverter(cfg.useTaiwanPhrases);
    const converted = converter(current);
    changedChars = countCharDifferences(current, converted);
    current = converted;
  }

  // Step C: Taiwan punctuation normalization
  if (cfg.convertTaiwanPunctuation) {
    const punct = convertTaiwanPunctuation(current, cfg.punctuation);
    current = punct.text;
    punctuationFixes = punct.fixes;
  }

  // Step D: Post-OpenCC custom dictionary (supports post-conversion Traditional rules like `範閑>范閑`)
  if (cfg.customDict.length > 0) {
    const post = applyCustomDictionary(current, cfg.customDict);
    current = post.text;
    customDictHits += post.hits;
  }

  // Restore pre-protected custom dictionary replacements last so neither OpenCC nor post-rules alter them
  if (protectedTokens.size > 0) {
    current = restoreProtectedTokens(current, protectedTokens);
  }

  return {
    text: current,
    changedChars,
    punctuationFixes,
    customDictHits,
  };
}

function countCharDifferences(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  let diff = Math.abs(a.length - b.length);
  for (let i = 0; i < len; i += 1) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) {
      diff += 1;
    }
  }
  return diff;
}

/**
 * Chapter heading regex covering common Chinese and English chapter formats
 */
const CHAPTER_HEADING_REGEX =
  /^(?:第[零〇一二三四五六七八九十百千萬两兩0-9]{1,8}[章回節节卷部集篇幕話话](?:[\s　:：\-—·、.].*)?|(?:楔子|序章|序言|前言|引子|引言|導言|导言|尾聲|尾声|終章|终章|後記|后记|番外|附錄|附录)(?:[\s　:：\-—·、.].*)?|Chapter\s+[0-9IVXLC]+(?:[\s:.\-—].*)?)$/i;

const SENTENCE_END_REGEX = /[。！？…」』》〉”’!?.\u3002]$/;

export function fixHardLineBreaks(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const paragraphs: string[] = [];
  let buffer = '';

  const flush = () => {
    if (buffer.trim()) {
      paragraphs.push(buffer.trim());
    }
    buffer = '';
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      flush();
      continue;
    }

    if (CHAPTER_HEADING_REGEX.test(trimmed)) {
      flush();
      paragraphs.push(trimmed);
      continue;
    }

    const startsWithIndent = /^[　\t]|^ {2,}/.test(rawLine);
    const startsDialogue = /^[「『“"]/.test(trimmed);

    if (!buffer) {
      buffer = trimmed;
      continue;
    }

    const prevEndsSentence = SENTENCE_END_REGEX.test(buffer);
    // Merge hard-wrapped lines when previous line didn't end a sentence and current line isn't indented
    if (!prevEndsSentence && !startsWithIndent && !startsDialogue && buffer.length < 180) {
      buffer += trimmed;
    } else {
      flush();
      buffer = trimmed;
    }
  }

  flush();
  return paragraphs.join('\n\n');
}

export function parseTxtIntoChapters(
  rawText: string,
  fallbackTitle: string,
  fixLineBreaksAndChapters: boolean,
): { title: string; author: string; chapters: ChapterData[] } {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = cleaned.split('\n');

  let detectedTitle = fallbackTitle;
  let detectedAuthor = '';

  // Look at the first few lines for 書名 / 作者 metadata
  const scanLimit = Math.min(lines.length, 8);
  let contentStartLine = 0;
  for (let i = 0; i < scanLimit; i += 1) {
    const l = lines[i].trim();
    if (!l) continue;
    const titleMatch = l.match(/^(?:書名|书名|標題|标题)\s*[：:]\s*(.+)$/);
    if (titleMatch) {
      detectedTitle = titleMatch[1].trim();
      contentStartLine = i + 1;
      continue;
    }
    const authorMatch = l.match(/^(?:作者|著|著者)\s*[：:]\s*(.+)$/);
    if (authorMatch) {
      detectedAuthor = authorMatch[1].trim();
      contentStartLine = i + 1;
      continue;
    }
    if (i === 0 && l.length <= 36 && !CHAPTER_HEADING_REGEX.test(l) && !/[。！？，]/.test(l)) {
      // If first line looks like a standalone book title followed by blank line or author
      const nextNonEmpty = lines.slice(i + 1, i + 4).find((x) => x.trim().length > 0)?.trim() ?? '';
      if (/^(?:作者|著)/.test(nextNonEmpty) || CHAPTER_HEADING_REGEX.test(nextNonEmpty)) {
        detectedTitle = l;
        contentStartLine = i + 1;
      }
    }
  }

  const bodyLines = lines.slice(contentStartLine);

  if (!fixLineBreaksAndChapters) {
    const fullText = bodyLines.join('\n').trim();
    return {
      title: detectedTitle,
      author: detectedAuthor,
      chapters: [
        {
          id: 'ch001',
          index: 1,
          title: detectedTitle || '正文',
          originalTitle: detectedTitle || '正文',
          text: fullText,
        },
      ],
    };
  }

  const chapters: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | null = null;

  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (trimmed && trimmed.length <= 60 && CHAPTER_HEADING_REGEX.test(trimmed)) {
      if (current && (current.lines.some((x) => x.trim()) || chapters.length > 0)) {
        chapters.push(current);
      }
      current = { title: trimmed, lines: [] };
    } else {
      if (!current) {
        if (!trimmed) continue;
        current = { title: '序', lines: [] };
      }
      current.lines.push(line);
    }
  }

  if (current && (current.lines.some((x) => x.trim()) || chapters.length === 0)) {
    chapters.push(current);
  }

  if (chapters.length === 0) {
    chapters.push({ title: detectedTitle || '正文', lines: bodyLines });
  }

  const formatted: ChapterData[] = chapters.map((ch, idx) => {
    const joined = ch.lines.join('\n');
    const fixed = fixHardLineBreaks(joined);
    return {
      id: `ch${String(idx + 1).padStart(3, '0')}`,
      index: idx + 1,
      title: ch.title,
      originalTitle: ch.title,
      text: fixed,
    };
  });

  return {
    title: detectedTitle,
    author: detectedAuthor,
    chapters: formatted,
  };
}

/**
 * Classic Simplified -> Multiple Traditional (一簡對多繁) watchlist
 * for step ④ 校驗與把關 so readers can inspect context sentences and add custom dict overrides.
 */
interface AmbiguousRule {
  simplified: string;
  candidates: string[];
  note: string;
}

const AMBIGUOUS_RULES: AmbiguousRule[] = [
  { simplified: '干', candidates: ['乾', '幹', '干'], note: '乾燥／能幹／干預' },
  { simplified: '发', candidates: ['發', '髮'], note: '發現／頭髮' },
  { simplified: '面', candidates: ['面', '麵'], note: '表面／麵條' },
  { simplified: '后', candidates: ['後', '后'], note: '之後／皇后' },
  { simplified: '里', candidates: ['裡', '里'], note: '裡面／公里、故里' },
  { simplified: '台', candidates: ['臺', '台', '檯', '颱'], note: '臺灣／舞台／櫃檯／颱風' },
  { simplified: '钟', candidates: ['鐘', '鍾'], note: '時鐘／姓氏鍾、鍾情' },
  { simplified: '范', candidates: ['範', '范'], note: '範圍／姓氏范' },
  { simplified: '复', candidates: ['復', '複', '覆'], note: '恢復／複雜／回覆' },
  { simplified: '历', candidates: ['歷', '曆'], note: '歷史／日曆' },
  { simplified: '只', candidates: ['只', '隻'], note: '只有／一隻' },
  { simplified: '准', candidates: ['準', '准'], note: '準備／批准' },
  { simplified: '制', candidates: ['制', '製'], note: '制度／製作' },
  { simplified: '云', candidates: ['雲', '云'], note: '白雲／人云亦云' },
  { simplified: '松', candidates: ['鬆', '松'], note: '輕鬆／松樹' },
  { simplified: '系', candidates: ['系', '係', '繫'], note: '系統／關係／聯繫' },
  { simplified: '余', candidates: ['餘', '余'], note: '其餘／姓氏余' },
  { simplified: '向', candidates: ['向', '嚮'], note: '方向／嚮往' },
  { simplified: '板', candidates: ['板', '闆'], note: '木板／老闆' },
  { simplified: '游', candidates: ['遊', '游'], note: '旅遊／游泳、姓氏游' },
  { simplified: '划', candidates: ['劃', '划'], note: '計畫／划船' },
  { simplified: '脏', candidates: ['髒', '臟'], note: '骯髒／心臟' },
];

export function scanAmbiguousCharacters(
  chapters: Array<{ title: string; originalText: string; convertedText?: string }>,
  convertSnippet?: (snippet: string) => string,
  maxExamplesPerChar = 3,
): AmbiguousItem[] {
  const results: AmbiguousItem[] = [];

  for (const rule of AMBIGUOUS_RULES) {
    let count = 0;
    const examples: AmbiguousExample[] = [];

    for (const ch of chapters) {
      const orig = ch.originalText;
      if (!orig.includes(rule.simplified)) continue;

      let searchIdx = 0;
      while (searchIdx < orig.length) {
        const idx = orig.indexOf(rule.simplified, searchIdx);
        if (idx === -1) break;
        count += 1;
        if (examples.length < maxExamplesPerChar) {
          const start = Math.max(0, idx - 12);
          const end = Math.min(orig.length, idx + 14);
          const rawWindow = orig.slice(start, end);
          const beforeSnippet = rawWindow.replace(/\s+/g, ' ').trim();

          // Convert the exact context window so before/after never drift even when phrase lengths differ
          let afterSnippet: string;
          if (convertSnippet) {
            afterSnippet = convertSnippet(rawWindow).replace(/\s+/g, ' ').trim();
          } else {
            const conv = ch.convertedText ?? orig;
            const convStart = Math.max(0, Math.min(conv.length, start));
            const convEnd = Math.max(convStart, Math.min(conv.length, end));
            afterSnippet = conv.slice(convStart, convEnd).replace(/\s+/g, ' ').trim();
          }

          examples.push({
            chapterTitle: ch.title,
            before: (start > 0 ? '…' : '') + beforeSnippet + (end < orig.length ? '…' : ''),
            after: (start > 0 ? '…' : '') + afterSnippet + (end < orig.length ? '…' : ''),
          });
        }
        searchIdx = idx + 1;
      }
    }

    if (count > 0) {
      results.push({
        simplified: rule.simplified,
        candidates: rule.candidates,
        note: rule.note,
        count,
        examples,
      });
    }
  }

  results.sort((a, b) => b.count - a.count);
  return results;
}

export function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Check UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes);
  }
  // Check UTF-16LE / BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  // Try strict UTF-8 first
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Fallback to GB18030 (common for Simplified Chinese TXT files!)
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      try {
        return new TextDecoder('big5').decode(bytes);
      } catch {
        return new TextDecoder('utf-8').decode(bytes);
      }
    }
  }
}
