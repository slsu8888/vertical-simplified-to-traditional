export type AppMode = 'convert' | 'font';

export type OutputFormat = 'epub' | 'txt' | 'pdf';

export type LayoutDirection = 'vertical' | 'horizontal';

export type CoverMode = 'auto' | 'upload' | 'keep';

export type CoverTheme = 'xuan' | 'ink' | 'celadon' | 'terracotta';

export interface KindleRecipeOptions {
  /** Enable the Send-to-Kindle vertical EPUB recipe */
  enabled: boolean;
  /** Keep page-progression-direction="rtl" on <spine> */
  keepSpineRtl: boolean;
  /** Add <meta name="primary-writing-mode" content="horizontal-rl"/> */
  addHorizontalRlMeta: boolean;
  /** Set <dc:language>zh-hant</dc:language> and html lang="zh-hant" */
  setLanguageZhHant: boolean;
  /** Keep existing vertical CSS untouched if source EPUB already has vertical-rl */
  keepVerticalCssUntouched: boolean;
}

export interface PunctuationOptions {
  convertQuotes: boolean;
  normalizeEllipsisAndDash: boolean;
  convertHalfwidthInCjk: boolean;
  trimExtraSpaces: boolean;
}

export interface LayoutAdvancedOptions {
  chapterStart: number;
  chapterEnd: number | null;
  useCustomTypography: boolean;
  lineHeight: number;
  paragraphSpacingEm: number;
  pageMarginMm: number;
  pageSize: 'a5' | 'a4' | 'b6' | '6inch';
  textIndentEm: number;
  tateChuYoko: boolean;
}

export interface MetadataOverrides {
  title: string;
  author: string;
  publisher: string;
  language: string;
}

export interface ConversionOptions {
  convertToTraditional: boolean;
  useTaiwanPhrases: boolean;
  convertTaiwanPunctuation: boolean;
  fixLineBreaksAndChapters: boolean;
  outputFormat: OutputFormat;
  direction: LayoutDirection;
  kindleRecipe: KindleRecipeOptions;
  punctuation: PunctuationOptions;
  layout: LayoutAdvancedOptions;
  metadata: MetadataOverrides;
  customDictionaryText: string;
  coverMode: CoverMode;
  coverTheme: CoverTheme;
  uploadedCoverDataUrl: string | null;
  uploadedCoverMime: string | null;
}

export interface CustomDictEntry {
  from: string;
  to: string;
}

export interface ChapterData {
  id: string;
  index: number;
  title: string;
  originalTitle: string;
  /** Plain text content (for preview, stats, TXT/PDF export) */
  text: string;
  /** Path inside EPUB (if source is EPUB) */
  epubPath?: string;
}

export interface AmbiguousExample {
  chapterTitle: string;
  before: string;
  after: string;
}

export interface AmbiguousItem {
  simplified: string;
  candidates: string[];
  note: string;
  count: number;
  examples: AmbiguousExample[];
}

export interface ConversionStats {
  chapterCount: number;
  totalChars: number;
  changedChars: number;
  punctuationFixes: number;
  customDictHits: number;
  imageCount: number;
}

export interface SourceEpubInfo {
  opfPath: string;
  hasExistingVerticalCss: boolean;
  verticalCssFiles: string[];
  originalSpineDirection: string | null;
  originalPrimaryWritingMode: string | null;
  originalLanguage: string | null;
  hasOriginalCover: boolean;
  originalCoverDataUrl: string | null;
  imageCount: number;
  rawOpfXml: string;
}

export interface LoadedBook {
  fileName: string;
  sourceType: 'txt' | 'epub';
  fileSize: number;
  arrayBuffer: ArrayBuffer;
  rawText?: string;
  title: string;
  author: string;
  publisher: string;
  chapters: ChapterData[];
  epubInfo?: SourceEpubInfo;
}

export interface KindleCheckItem {
  key: 'spine' | 'meta' | 'language' | 'css';
  label: string;
  expected: string;
  actual: string;
  passed: boolean;
  detail: string;
}

export interface KindleVerificationReport {
  enabled: boolean;
  direction: LayoutDirection;
  allPassed: boolean;
  items: KindleCheckItem[];
  opfSnippet: string;
  cssSummary: string;
}

export interface BookAnalysis {
  stats: ConversionStats;
  convertedTitle: string;
  convertedAuthor: string;
  previewChapters: Array<{ title: string; paragraphs: string[] }>;
  ambiguousItems: AmbiguousItem[];
  kindlePreview: KindleVerificationReport;
}

export interface ConversionResult {
  blob: Blob;
  outputFileName: string;
  mimeType: string;
  stats: ConversionStats;
  kindleReport?: KindleVerificationReport;
  generatedOpfXml?: string;
  generatedCssSummary?: string;
  printableHtml?: string;
}
