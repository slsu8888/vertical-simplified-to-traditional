import './style.css';
import type {
  AppMode,
  BookAnalysis,
  ConversionOptions,
  ConversionResult,
  CoverTheme,
  LayoutDirection,
  LoadedBook,
  OutputFormat,
} from './types.ts';
import { analyzeBook, convertBook, loadBookFile } from './engine/epubProcessor.ts';
import { COVER_THEMES, renderCoverToCanvas } from './engine/coverGenerator.ts';
import { createSampleTxtFile, createSampleVerticalEpubFile } from './engine/sampleBook.ts';
import {
  loadCustomFont,
  packageReaderFontZip,
  type LoadedFontFile,
  type ReaderTarget,
} from './engine/fontTool.ts';

interface AppState {
  mode: AppMode;
  book: LoadedBook | null;
  analysis: BookAnalysis | null;
  previewChapterIdx: number;
  options: ConversionOptions;
  isConverting: boolean;
  progressPercent: number;
  progressMessage: string;
  errorMessage: string | null;
  result: ConversionResult | null;
  abortController: AbortController | null;
  // Font tool state
  fontFile: LoadedFontFile | null;
  fontDirection: LayoutDirection;
  fontSizePx: number;
  fontLineHeight: number;
  fontReaderTarget: ReaderTarget;
  fontDisplayName: string;
  fontError: string | null;
}

const state: AppState = {
  mode: 'convert',
  book: null,
  analysis: null,
  previewChapterIdx: 0,
  options: {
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
    coverMode: 'auto',
    coverTheme: 'xuan',
    uploadedCoverDataUrl: null,
    uploadedCoverMime: null,
  },
  isConverting: false,
  progressPercent: 0,
  progressMessage: '',
  errorMessage: null,
  result: null,
  abortController: null,
  fontFile: null,
  fontDirection: 'vertical',
  fontSizePx: 20,
  fontLineHeight: 1.85,
  fontReaderTarget: 'kindle',
  fontDisplayName: '',
  fontError: null,
};

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

function recomputeAnalysis() {
  if (!state.book) {
    state.analysis = null;
    return;
  }
  state.analysis = analyzeBook(state.book, state.options);
  if (state.previewChapterIdx >= state.analysis.previewChapters.length) {
    state.previewChapterIdx = 0;
  }
}

function mountShell() {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (!app) return;

  app.innerHTML = `
    <header class="site-header">
      <div class="header-inner">
        <a href="#top" class="brand" id="brand-home">
          <span class="brand-title">繁字工房</span>
          <span class="brand-sub">繁體直排電子書工坊 · 內建 Kindle 直排配方</span>
        </a>
        <nav class="header-nav" aria-label="主導覽">
          <button type="button" class="nav-link active" id="nav-convert" data-mode="convert">簡轉繁</button>
          <button type="button" class="nav-link" id="nav-font" data-mode="font">換字體</button>
          <a href="#step-2" class="nav-link" id="nav-kindle">Kindle 配方</a>
          <a href="#rules-section" class="nav-link" id="nav-rules">標點與說明</a>
        </nav>
      </div>
    </header>

    <main class="main-wrap" id="top">
      <h1 class="hero-tagline">讓你的電子書閱讀器，好好讀繁體中文。</h1>

      <!-- Dual Mode Switcher -->
      <div class="mode-switcher" role="tablist" aria-label="功能模式切換">
        <button type="button" class="mode-btn" id="mode-btn-font" role="tab" aria-selected="false">
          <span class="mode-icon">字</span>
          <span class="mode-text">
            <span class="mode-title">換字體</span>
            <span class="mode-desc">挑字體，直排預覽與打包閱讀器字體</span>
          </span>
        </button>
        <button type="button" class="mode-btn active" id="mode-btn-convert" role="tab" aria-selected="true">
          <span class="mode-icon">書</span>
          <span class="mode-text">
            <span class="mode-title">簡轉繁</span>
            <span class="mode-desc">轉台灣繁體 + 直排 + Kindle 配方</span>
          </span>
        </button>
      </div>

      <!-- 5-Step Pills (convert mode) -->
      <div class="step-pills" id="step-pills">
        <button type="button" class="step-pill current" data-scroll="#step-1" id="pill-1">1 選書</button>
        <button type="button" class="step-pill" data-scroll="#step-2" id="pill-2">2 排版</button>
        <button type="button" class="step-pill" data-scroll="#step-3" id="pill-3">3 封面</button>
        <button type="button" class="step-pill" data-scroll="#step-4" id="pill-4">4 校驗</button>
        <button type="button" class="step-pill" data-scroll="#step-5" id="pill-5">5 下載</button>
      </div>

      <!-- Unified Drag & Drop Zone -->
      <div class="dropzone" id="global-dropzone" tabindex="0" role="button" aria-label="拖放書檔或字體到這裡，或點一下選擇檔案">
        <input type="file" id="global-file-input" class="hidden" accept=".epub,.txt,.md,.ttf,.otf,.woff2,.woff" />
        <p class="dropzone-title" id="dropzone-title">拖放書檔到這裡，或點一下選擇檔案</p>
        <p class="dropzone-sub" id="dropzone-sub">支援 .epub / .txt（拖入 .ttf / .otf 字體檔會自動切到換字體模式）</p>
        <p class="dropzone-note">字體和書都只在你的電腦處理，不上傳，建議先備份</p>
      </div>

      <!-- Global Error Banner -->
      <div id="global-error" class="alert-banner hidden" role="alert"></div>

      <!-- ==================== CONVERT WORKSPACE ==================== -->
      <div id="convert-workspace">

        <!-- ① 選書 -->
        <section class="step-section" id="step-1">
          <div class="section-head">
            <h2 class="section-title">① 選書</h2>
          </div>
          <p class="section-lead">拖進來就好，系統看副檔名自動判斷，不用再選一次要做什麼。</p>

          <div class="card">
            <div class="file-row">
              <button type="button" class="btn-primary" id="btn-pick-book">選擇檔案</button>
              <span class="file-status" id="book-file-status">未選擇任何檔案 · 支援 .epub / .txt，只在本機處理，不上傳</span>
            </div>

            <div class="demo-row">
              <span class="demo-label">想直接體驗？</span>
              <button type="button" class="btn-ghost-sm" id="btn-demo-epub">載入範例直排 EPUB（測 Kindle 配方）</button>
              <button type="button" class="btn-ghost-sm" id="btn-demo-txt">載入範例簡體 TXT</button>
            </div>

            <p class="toggle-caption">預設全部開著，不用一個一個勾：</p>
            <div class="pill-group">
              <button type="button" class="toggle-pill active" id="toggle-s2t">簡轉繁 ✓ 台灣用詞</button>
              <button type="button" class="toggle-pill active" id="toggle-punct">台灣標點 ✓</button>
              <button type="button" class="toggle-pill active" id="toggle-breaks">修正斷行與章節標題 ✓</button>
            </div>

            <div class="layout-summary-line" id="step1-layout-summary"></div>
          </div>
        </section>

        <!-- ② 排版設定 -->
        <section class="step-section" id="step-2">
          <div class="section-head">
            <h2 class="section-title">② 排版設定</h2>
            <span class="section-hint">（只留核心：輸出格式、方向、Kindle 直排配方）</span>
          </div>

          <div class="card">
            <div class="setting-row">
              <span class="setting-label">輸出格式：</span>
              <div class="choice-group" id="format-choices">
                <button type="button" class="choice-btn active" data-format="epub">EPUB</button>
                <button type="button" class="choice-btn" data-format="txt">TXT</button>
                <button type="button" class="choice-btn" data-format="pdf">PDF</button>
              </div>
            </div>

            <div class="setting-row">
              <span class="setting-label">方向：</span>
              <div class="choice-group" id="direction-choices">
                <button type="button" class="choice-btn active" data-dir="vertical">直排</button>
                <button type="button" class="choice-btn" data-dir="horizontal">橫排</button>
              </div>
            </div>

            <!-- Kindle Vertical EPUB Recipe Panel -->
            <div class="kindle-recipe-box" id="kindle-recipe-box">
              <div class="kindle-recipe-head">
                <span class="kindle-recipe-title">直排書送 Kindle 配方</span>
                <label class="kindle-switch">
                  <input type="checkbox" id="chk-kindle-recipe" checked />
                  <span id="lbl-kindle-status">已啟用（推薦）</span>
                </label>
              </div>
              <div class="recipe-chips" id="kindle-recipe-chips">
                <span class="recipe-chip">spine 保留 <code>rtl</code></span>
                <span class="recipe-chip">加 <code>horizontal-rl</code> meta</span>
                <span class="recipe-chip">語言 <code>zh-hant</code></span>
                <span class="recipe-chip">CSS 直排不動</span>
              </div>
            </div>

            <div class="setting-notes" id="step2-notes"></div>
          </div>

          <!-- Accordion 1: 範圍與版面 -->
          <details class="accordion" id="acc-layout">
            <summary>範圍與版面（進階：從 / 到、行距、段距、頁邊、頁面尺寸）</summary>
            <div class="accordion-body">
              <div class="form-grid">
                <div class="field">
                  <label for="inp-ch-start">開始章節（從第幾章）</label>
                  <input type="number" id="inp-ch-start" min="1" value="1" />
                </div>
                <div class="field">
                  <label for="inp-ch-end">結束章節（留空為到最後）</label>
                  <input type="number" id="inp-ch-end" min="1" placeholder="全部章節" />
                </div>
                <div class="field">
                  <label for="inp-indent">段落首行縮排（em）</label>
                  <input type="number" id="inp-indent" min="0" max="4" step="0.5" value="2" />
                </div>
                <div class="field">
                  <label for="sel-page-size">PDF 頁面尺寸</label>
                  <select id="sel-page-size">
                    <option value="a5" selected>A5（148 × 210 mm，推薦）</option>
                    <option value="b6">B6（128 × 182 mm，口袋書）</option>
                    <option value="6inch">6 吋閱讀器（90 × 122 mm）</option>
                    <option value="a4">A4（210 × 297 mm）</option>
                  </select>
                </div>
                <div class="field">
                  <label for="inp-line-height">行距（PDF／自訂覆寫用）</label>
                  <input type="number" id="inp-line-height" min="1.2" max="2.6" step="0.05" value="1.75" />
                </div>
                <div class="field">
                  <label for="inp-para-space">段距（em）</label>
                  <input type="number" id="inp-para-space" min="0" max="2" step="0.2" value="0" />
                </div>
                <div class="field">
                  <label for="inp-margin">PDF 頁邊距（mm）</label>
                  <input type="number" id="inp-margin" min="4" max="30" value="14" />
                </div>
              </div>
              <div class="check-list">
                <label class="check-item">
                  <input type="checkbox" id="chk-tcy" checked />
                  <span>直排二位數自動縱中橫（tate-chu-yoko）</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-custom-typo" />
                  <span>於新建 EPUB 寫入固定行距與段距（預設交由閱讀器調整）</span>
                </label>
              </div>
            </div>
          </details>

          <!-- Accordion 2: 進階設定 -->
          <details class="accordion" id="acc-advanced">
            <summary>進階設定（書目資訊、Kindle 配方細項、標點細項，一般不需修改）</summary>
            <div class="accordion-body">
              <div class="form-grid">
                <div class="field">
                  <label for="inp-meta-title">書名覆寫（留空自動偵測並轉繁）</label>
                  <input type="text" id="inp-meta-title" placeholder="自動從書檔讀取" />
                </div>
                <div class="field">
                  <label for="inp-meta-author">作者覆寫</label>
                  <input type="text" id="inp-meta-author" placeholder="自動從書檔讀取" />
                </div>
                <div class="field">
                  <label for="inp-meta-pub">出版社</label>
                  <input type="text" id="inp-meta-pub" placeholder="繁字工房" />
                </div>
                <div class="field">
                  <label for="inp-meta-lang">語言代碼（dc:language）</label>
                  <input type="text" id="inp-meta-lang" value="zh-hant" />
                </div>
              </div>

              <p class="sub-heading">Kindle 直排配方細項</p>
              <div class="check-list">
                <label class="check-item">
                  <input type="checkbox" id="chk-k-spine" checked />
                  <span>spine 保留 page-progression-direction="rtl"</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-k-meta" checked />
                  <span>加入 primary-writing-mode="horizontal-rl" meta</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-k-lang" checked />
                  <span>語言強制設為 zh-hant</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-k-css" checked />
                  <span>原 EPUB 已有直排 CSS 時完整保留不動</span>
                </label>
              </div>

              <p class="sub-heading">轉換與台灣標點細項</p>
              <div class="check-list">
                <label class="check-item">
                  <input type="checkbox" id="chk-tw-phrases" checked />
                  <span>轉換台灣習慣用語（例：軟件→軟體、視頻→影片）</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-p-quotes" checked />
                  <span>引號轉台灣直角引號（「」與『』）</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-p-ellipsis" checked />
                  <span>正規化刪節號（……）與全形破折號（——）</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-p-halfwidth" checked />
                  <span>中文旁半形逗號／問號／驚嘆號轉全形</span>
                </label>
                <label class="check-item">
                  <input type="checkbox" id="chk-p-spaces" checked />
                  <span>清除中文與標點間的多餘空格</span>
                </label>
              </div>
            </div>
          </details>
        </section>

        <!-- ③ 封面 -->
        <section class="step-section" id="step-3">
          <div class="section-head">
            <h2 class="section-title">③ 封面</h2>
          </div>

          <div class="card">
            <div class="setting-row" style="margin-bottom:0;">
              <span class="setting-label">封面：</span>
              <div class="choice-group" id="cover-mode-choices">
                <button type="button" class="choice-btn active" data-cover="auto">自動產生</button>
                <button type="button" class="choice-btn" data-cover="upload">本機圖片</button>
                <button type="button" class="choice-btn hidden" data-cover="keep" id="btn-cover-keep">保留原書封面</button>
              </div>
            </div>
            <input type="file" id="cover-file-input" class="hidden" accept="image/jpeg,image/png,image/webp" />
            <div id="cover-workspace-container"></div>
          </div>
        </section>

        <!-- ④ 校驗與把關 -->
        <section class="step-section" id="step-4">
          <div class="section-head">
            <h2 class="section-title">④ 校驗與把關</h2>
          </div>

          <div class="card">
            <div id="validation-content">
              <p class="empty-hint">選好書，這裡會列出讀到幾章、改了什麼、Kindle 直排配方即時檢查、和一字多種繁體寫法的地方（附例句）。</p>
            </div>

            <details class="accordion" id="acc-dict" style="margin-top:12px;">
              <summary>自訂字典（固定人名、專有名詞譯法，每行一條：舊&gt;新）</summary>
              <div class="accordion-body">
                <textarea
                  id="txt-custom-dict"
                  class="dict-textarea"
                  placeholder="每行一條，用 > 分隔，例如：&#10;干面>乾麵&#10;范闲>范閑&#10;软件>軟體"
                ></textarea>
              </div>
            </details>
          </div>
        </section>

        <!-- ⑤ 下載 -->
        <section class="step-section" id="step-5">
          <div class="section-head">
            <h2 class="section-title">⑤ 下載</h2>
          </div>
          <p class="section-lead">按下去就開始排版、產生檔案。</p>

          <div class="download-actions">
            <button type="button" class="btn-primary btn-convert-lg" id="btn-start-convert" disabled>
              開始轉換並下載書檔
            </button>
            <button type="button" class="btn-secondary" id="btn-cancel-convert" disabled>取消</button>
          </div>

          <div id="progress-box" class="progress-box hidden">
            <div class="progress-bar-track">
              <div class="progress-bar-fill" id="progress-fill" style="width:0%"></div>
            </div>
            <div class="progress-text" id="progress-text">準備中…</div>
          </div>

          <div id="result-box" class="hidden"></div>
        </section>
      </div>

      <!-- ==================== FONT WORKSPACE (換字體) ==================== -->
      <div id="font-workspace" class="hidden">
        <section class="step-section">
          <div class="section-head">
            <h2 class="section-title">① 挑選字體並試排繁體直排</h2>
          </div>
          <p class="section-lead">載入本機 .ttf / .otf / .woff2 字體，即時檢視直排台灣標點表現，並一鍵打包成 Kindle / Kobo / Boox 閱讀器字體資料夾。</p>

          <div class="card">
            <div class="file-row">
              <button type="button" class="btn-primary" id="btn-pick-font">選擇字體檔案</button>
              <span class="file-status" id="font-file-status">尚未載入字體 · 目前以預設明體示範直排效果</span>
            </div>

            <div class="font-controls-row">
              <div class="choice-group" id="font-dir-choices">
                <button type="button" class="choice-btn active" data-fdir="vertical">直排預覽</button>
                <button type="button" class="choice-btn" data-fdir="horizontal">橫排預覽</button>
              </div>
              <label class="font-slider">
                <span>字級 <strong id="font-size-val">20</strong>px</span>
                <input type="range" id="rng-font-size" min="15" max="32" value="20" />
              </label>
              <label class="font-slider">
                <span>行距 <strong id="font-lh-val">1.85</strong></span>
                <input type="range" id="rng-font-lh" min="1.4" max="2.4" step="0.05" value="1.85" />
              </label>
            </div>

            <div class="font-preview-canvas vertical" id="font-preview-box">
              <h3 style="margin:0 0 0 1em;font-weight:700;">春夜喜雨・直排試排</h3>
              <p style="text-indent:2em;margin:0;">「好書值得用最舒服的字體慢慢讀。」推開舊書店的木門，紙墨與松木的香氣撲面而來……無論是『台灣引號』、全形破折號——或是繁體直排的呼吸節奏，都能在這塊墨水屏試排區裡一眼確認。</p>
              <p style="text-indent:2em;margin:0;">永和九年，歲在癸丑，暮春之初，會於會稽山陰之蘭亭，修禊事也。群賢畢至，少長咸集。</p>
            </div>
          </div>
        </section>

        <section class="step-section">
          <div class="section-head">
            <h2 class="section-title">② 打包成閱讀器字體檔</h2>
          </div>
          <div class="card">
            <div class="setting-row">
              <span class="setting-label">目標閱讀器：</span>
              <div class="choice-group" id="font-target-choices">
                <button type="button" class="choice-btn active" data-target="kindle">Kindle（fonts/）</button>
                <button type="button" class="choice-btn" data-target="kobo">Kobo（fonts/）</button>
                <button type="button" class="choice-btn" data-target="boox">Boox / Readmoo（Fonts/）</button>
              </div>
            </div>
            <div class="form-grid" style="margin-bottom:14px;">
              <div class="field">
                <label for="inp-font-name">匯出字體檔名（不含副檔名）</label>
                <input type="text" id="inp-font-name" placeholder="例如：GenYoMinTW-Regular" />
              </div>
            </div>
            <button type="button" class="btn-primary" id="btn-download-font-zip" disabled>下載閱讀器字體壓縮包（含安裝說明）</button>
          </div>
        </section>
      </div>

      <!-- ==================== RULES & CREDITS CARD ==================== -->
      <section class="rules-card" id="rules-section">
        <h2>台灣標點規則與字體來源</h2>

        <details class="accordion">
          <summary>台灣標點：這個工具會幫你處理什麼</summary>
          <div class="accordion-body">
            <ul class="rules-list">
              <li>彎引號 <code>“ ”</code> 自動轉為台灣直角單引號 <code>「 」</code>，巢狀單引號 <code>‘ ’</code> 轉為雙引號 <code>『 』</code>（並略過英文縮寫撇號如 don’t）。</li>
              <li>刪節號統一為標準六點 <code>……</code>，破折號統一為全形 <code>——</code>，直排閱讀器呈現不歪斜。</li>
              <li>中文文字旁的半形標點（<code>, ! ? ; : ( )</code>）自動轉為全形，同時保留網址與小數點數字。</li>
              <li>採用 OpenCC 台灣正體與台灣常用詞彙對照（<code>cn → twp</code>），並提供一簡對多繁例句把關與自訂字典覆寫。</li>
            </ul>
          </div>
        </details>

        <details class="accordion" style="margin-top:8px;">
          <summary>Kindle 直排書配方：為什麼要這樣設？</summary>
          <div class="accordion-body">
            <ul class="rules-list">
              <li><strong>spine 保留 rtl</strong>：在 <code>content.opf</code> 的 <code>&lt;spine page-progression-direction="rtl"&gt;</code> 保留右向左翻頁。</li>
              <li><strong>加 horizontal-rl meta</strong>：在 <code>&lt;metadata&gt;</code> 加入 <code>&lt;meta name="primary-writing-mode" content="horizontal-rl"/&gt;</code>（取代原本可能造成異常的 <code>vertical-rl</code>），讓 Send to Kindle 轉成 KFX 時正確保留繁中直排與字型選擇。</li>
              <li><strong>語言 zh-hant</strong>：設定 <code>&lt;dc:language&gt;zh-hant&lt;/dc:language&gt;</code> 與章節 <code>lang="zh-hant"</code>，啟用 Kindle 繁體字型與斷行規則。</li>
              <li><strong>CSS 直排不動</strong>：若原 EPUB 已含 <code>writing-mode: vertical-rl</code> 等直排 CSS，完整保留原檔不動；若原書為純文字或橫排，則補上乾淨標準直排 CSS，字體與字級留給閱讀器決定。</li>
            </ul>
          </div>
        </details>

        <p class="font-credits">
          推薦繁體開源字體來源：芫荽、霞鶩文楷 TC、思源宋體 TC、思源黑體 TC、源樣明體 TW、源泉圓體 TW、jf open 粉圓、台北黑體、全字庫正楷體、全字庫正宋體、獅尾四季春、清松手寫體、馬路口圓體。各字體保留原授權與保留名稱規則。本工具全程於瀏覽器本機運算，不會上傳任何書檔或字體。
        </p>
      </section>
    </main>

    <footer class="site-footer">
      <div class="footer-links">
        <span>純本機運算 · 檔案不上傳</span>
        <span>OpenCC 台灣繁體詞彙</span>
        <span>Kindle 直排配方（rtl + horizontal-rl + zh-hant + CSS 不動）</span>
      </div>
      <div>繁字工房 · 繁體直排電子書工坊</div>
    </footer>

    <button type="button" class="back-to-top" id="btn-back-top" title="回到頂端" aria-label="回到頂端">↑</button>
  `;
}

function bindEvents() {
  // Mode switching
  const switchMode = (mode: AppMode) => {
    state.mode = mode;
    updateModeUI();
  };

  document.getElementById('mode-btn-convert')?.addEventListener('click', () => switchMode('convert'));
  document.getElementById('mode-btn-font')?.addEventListener('click', () => switchMode('font'));
  document.getElementById('nav-convert')?.addEventListener('click', () => switchMode('convert'));
  document.getElementById('nav-font')?.addEventListener('click', () => switchMode('font'));
  document.getElementById('nav-kindle')?.addEventListener('click', () => {
    if (state.mode !== 'convert') switchMode('convert');
  });

  // Step pills smooth scroll
  document.querySelectorAll<HTMLButtonElement>('#step-pills .step-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.scroll;
      if (target) {
        document.querySelector(target)?.scrollIntoView({ behavior: 'smooth' });
      }
    });
  });

  // Back to top
  document.getElementById('btn-back-top')?.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Unified Dropzone & File Input
  const dropzone = document.getElementById('global-dropzone')!;
  const globalInput = document.getElementById('global-file-input') as HTMLInputElement;

  const openFilePicker = (accept?: string) => {
    if (accept) globalInput.accept = accept;
    else globalInput.accept = '.epub,.txt,.md,.ttf,.otf,.woff2,.woff';
    globalInput.value = '';
    globalInput.click();
  };

  dropzone.addEventListener('click', () => openFilePicker());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFilePicker();
    }
  });
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('drag-over');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) void handleIncomingFile(file);
  });

  globalInput.addEventListener('change', () => {
    const file = globalInput.files?.[0];
    if (file) void handleIncomingFile(file);
  });

  document.getElementById('btn-pick-book')?.addEventListener('click', () => openFilePicker('.epub,.txt,.md'));
  document.getElementById('btn-pick-font')?.addEventListener('click', () => openFilePicker('.ttf,.otf,.woff2,.woff'));

  // Demo buttons
  document.getElementById('btn-demo-epub')?.addEventListener('click', async () => {
    const file = await createSampleVerticalEpubFile();
    await handleIncomingFile(file);
  });
  document.getElementById('btn-demo-txt')?.addEventListener('click', async () => {
    const file = createSampleTxtFile();
    await handleIncomingFile(file);
  });

  // Step 1 Toggle Pills
  document.getElementById('toggle-s2t')?.addEventListener('click', () => {
    state.options.convertToTraditional = !state.options.convertToTraditional;
    onOptionsChanged();
  });
  document.getElementById('toggle-punct')?.addEventListener('click', () => {
    state.options.convertTaiwanPunctuation = !state.options.convertTaiwanPunctuation;
    onOptionsChanged();
  });
  document.getElementById('toggle-breaks')?.addEventListener('click', () => {
    state.options.fixLineBreaksAndChapters = !state.options.fixLineBreaksAndChapters;
    onOptionsChanged();
  });

  // Step 2 Format & Direction Choices
  document.querySelectorAll<HTMLButtonElement>('#format-choices .choice-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.options.outputFormat = btn.dataset.format as OutputFormat;
      onOptionsChanged();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('#direction-choices .choice-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.options.direction = btn.dataset.dir as LayoutDirection;
      onOptionsChanged();
    });
  });

  // Kindle Recipe main toggle & sub-checks
  const chkKindle = document.getElementById('chk-kindle-recipe') as HTMLInputElement;
  chkKindle.addEventListener('change', () => {
    state.options.kindleRecipe.enabled = chkKindle.checked;
    onOptionsChanged();
  });

  bindCheckbox('chk-k-spine', (v) => {
    state.options.kindleRecipe.keepSpineRtl = v;
  });
  bindCheckbox('chk-k-meta', (v) => {
    state.options.kindleRecipe.addHorizontalRlMeta = v;
  });
  bindCheckbox('chk-k-lang', (v) => {
    state.options.kindleRecipe.setLanguageZhHant = v;
  });
  bindCheckbox('chk-k-css', (v) => {
    state.options.kindleRecipe.keepVerticalCssUntouched = v;
  });

  // Layout advanced inputs
  bindNumberInput('inp-ch-start', (v) => {
    state.options.layout.chapterStart = Math.max(1, Math.floor(v || 1));
  });
  bindNumberInput('inp-ch-end', (v, raw) => {
    state.options.layout.chapterEnd = raw.trim() ? Math.max(1, Math.floor(v)) : null;
  });
  bindNumberInput('inp-indent', (v) => {
    state.options.layout.textIndentEm = Math.max(0, v);
  });
  bindNumberInput('inp-line-height', (v) => {
    state.options.layout.lineHeight = Math.max(1.1, v || 1.75);
  });
  bindNumberInput('inp-para-space', (v) => {
    state.options.layout.paragraphSpacingEm = Math.max(0, v);
  });
  bindNumberInput('inp-margin', (v) => {
    state.options.layout.pageMarginMm = Math.max(2, v || 14);
  });
  document.getElementById('sel-page-size')?.addEventListener('change', (e) => {
    state.options.layout.pageSize = (e.target as HTMLSelectElement).value as ConversionOptions['layout']['pageSize'];
    onOptionsChanged();
  });
  bindCheckbox('chk-tcy', (v) => {
    state.options.layout.tateChuYoko = v;
  });
  bindCheckbox('chk-custom-typo', (v) => {
    state.options.layout.useCustomTypography = v;
  });

  // Metadata overrides
  bindTextInput('inp-meta-title', (v) => {
    state.options.metadata.title = v;
  });
  bindTextInput('inp-meta-author', (v) => {
    state.options.metadata.author = v;
  });
  bindTextInput('inp-meta-pub', (v) => {
    state.options.metadata.publisher = v;
  });
  bindTextInput('inp-meta-lang', (v) => {
    state.options.metadata.language = v || 'zh-hant';
  });

  // Punctuation sub-checks
  bindCheckbox('chk-tw-phrases', (v) => {
    state.options.useTaiwanPhrases = v;
  });
  bindCheckbox('chk-p-quotes', (v) => {
    state.options.punctuation.convertQuotes = v;
  });
  bindCheckbox('chk-p-ellipsis', (v) => {
    state.options.punctuation.normalizeEllipsisAndDash = v;
  });
  bindCheckbox('chk-p-halfwidth', (v) => {
    state.options.punctuation.convertHalfwidthInCjk = v;
  });
  bindCheckbox('chk-p-spaces', (v) => {
    state.options.punctuation.trimExtraSpaces = v;
  });

  // Step 3 Cover Mode
  document.querySelectorAll<HTMLButtonElement>('#cover-mode-choices .choice-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.cover as ConversionOptions['coverMode'];
      state.options.coverMode = mode;
      renderCoverSection();
    });
  });

  const coverInput = document.getElementById('cover-file-input') as HTMLInputElement;
  coverInput.addEventListener('change', () => {
    const file = coverInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.options.uploadedCoverDataUrl = typeof reader.result === 'string' ? reader.result : null;
      state.options.uploadedCoverMime = file.type || 'image/jpeg';
      state.options.coverMode = 'upload';
      renderCoverSection();
    };
    reader.readAsDataURL(file);
  });

  // Step 4 Custom Dictionary
  let dictTimer: number | undefined;
  const dictArea = document.getElementById('txt-custom-dict') as HTMLTextAreaElement;
  dictArea.addEventListener('input', () => {
    state.options.customDictionaryText = dictArea.value;
    window.clearTimeout(dictTimer);
    dictTimer = window.setTimeout(() => {
      onOptionsChanged();
    }, 180);
  });

  // Step 5 Convert & Cancel
  document.getElementById('btn-start-convert')?.addEventListener('click', () => void runConversion());
  document.getElementById('btn-cancel-convert')?.addEventListener('click', () => {
    state.abortController?.abort();
  });

  // Font workspace events
  document.querySelectorAll<HTMLButtonElement>('#font-dir-choices .choice-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.fontDirection = btn.dataset.fdir as LayoutDirection;
      updateFontWorkspaceUI();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('#font-target-choices .choice-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.fontReaderTarget = btn.dataset.target as ReaderTarget;
      updateFontWorkspaceUI();
    });
  });
  document.getElementById('rng-font-size')?.addEventListener('input', (e) => {
    state.fontSizePx = Number((e.target as HTMLInputElement).value);
    updateFontWorkspaceUI();
  });
  document.getElementById('rng-font-lh')?.addEventListener('input', (e) => {
    state.fontLineHeight = Number((e.target as HTMLInputElement).value);
    updateFontWorkspaceUI();
  });
  document.getElementById('inp-font-name')?.addEventListener('input', (e) => {
    state.fontDisplayName = (e.target as HTMLInputElement).value;
  });
  document.getElementById('btn-download-font-zip')?.addEventListener('click', async () => {
    if (!state.fontFile) return;
    const { blob, fileName } = await packageReaderFontZip(
      state.fontFile,
      state.fontReaderTarget,
      state.fontDisplayName,
    );
    triggerBlobDownload(blob, fileName);
  });
}

function bindCheckbox(id: string, setter: (checked: boolean) => void) {
  const el = document.getElementById(id) as HTMLInputElement | null;
  el?.addEventListener('change', () => {
    setter(el.checked);
    onOptionsChanged();
  });
}

function bindTextInput(id: string, setter: (val: string) => void) {
  const el = document.getElementById(id) as HTMLInputElement | null;
  let timer: number | undefined;
  el?.addEventListener('input', () => {
    setter(el.value);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => onOptionsChanged(), 180);
  });
}

function bindNumberInput(id: string, setter: (val: number, raw: string) => void) {
  const el = document.getElementById(id) as HTMLInputElement | null;
  el?.addEventListener('input', () => {
    setter(Number(el.value), el.value);
    onOptionsChanged();
  });
}

async function handleIncomingFile(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  setGlobalError(null);

  // Auto-switch to 換字體 mode if user drops a font file
  if (['ttf', 'otf', 'woff2', 'woff'].includes(ext)) {
    state.mode = 'font';
    updateModeUI();
    try {
      const nextFont = await loadCustomFont(file);
      if (state.fontFile?.objectUrl) {
        URL.revokeObjectURL(state.fontFile.objectUrl);
      }
      state.fontFile = nextFont;
      state.fontDisplayName = file.name.replace(/\.[^.]+$/, '');
      const nameInp = document.getElementById('inp-font-name') as HTMLInputElement | null;
      if (nameInp) nameInp.value = state.fontDisplayName;
      state.fontError = null;
      updateFontWorkspaceUI();
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : '無法讀取字體檔案');
    }
    return;
  }

  // Otherwise ensure we are in 簡轉繁 mode
  if (state.mode !== 'convert') {
    state.mode = 'convert';
    updateModeUI();
  }

  try {
    const book = await loadBookFile(file);
    state.book = book;
    state.result = null;
    state.previewChapterIdx = 0;

    // Reset metadata override fields for the newly loaded book
    state.options.metadata.title = '';
    state.options.metadata.author = '';
    state.options.metadata.publisher = '';
    (document.getElementById('inp-meta-title') as HTMLInputElement).value = '';
    (document.getElementById('inp-meta-author') as HTMLInputElement).value = '';
    (document.getElementById('inp-meta-pub') as HTMLInputElement).value = '';

    // Reset chapter range
    state.options.layout.chapterStart = 1;
    state.options.layout.chapterEnd = null;
    (document.getElementById('inp-ch-start') as HTMLInputElement).value = '1';
    (document.getElementById('inp-ch-end') as HTMLInputElement).value = '';

    // If source EPUB has an original cover, default to keeping it (user can switch to auto/upload anytime)
    if (book.sourceType === 'epub' && book.epubInfo?.hasOriginalCover) {
      state.options.coverMode = 'keep';
    } else if (state.options.coverMode === 'keep') {
      state.options.coverMode = 'auto';
    }

    onOptionsChanged();
  } catch (err) {
    setGlobalError(err instanceof Error ? err.message : '讀取書檔時發生錯誤');
  }
}

function setGlobalError(msg: string | null) {
  state.errorMessage = msg;
  const el = document.getElementById('global-error');
  if (!el) return;
  if (msg) {
    el.textContent = msg;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
}

function onOptionsChanged() {
  recomputeAnalysis();
  renderAllConvertSections();
}

function updateModeUI() {
  const isConvert = state.mode === 'convert';
  document.getElementById('convert-workspace')?.classList.toggle('hidden', !isConvert);
  document.getElementById('font-workspace')?.classList.toggle('hidden', isConvert);
  document.getElementById('step-pills')?.classList.toggle('hidden', !isConvert);

  const btnConv = document.getElementById('mode-btn-convert')!;
  const btnFont = document.getElementById('mode-btn-font')!;
  btnConv.classList.toggle('active', isConvert);
  btnConv.setAttribute('aria-selected', String(isConvert));
  btnFont.classList.toggle('active', !isConvert);
  btnFont.setAttribute('aria-selected', String(!isConvert));

  document.getElementById('nav-convert')?.classList.toggle('active', isConvert);
  document.getElementById('nav-font')?.classList.toggle('active', !isConvert);

  const dzTitle = document.getElementById('dropzone-title')!;
  const dzSub = document.getElementById('dropzone-sub')!;
  if (isConvert) {
    dzTitle.textContent = '拖放書檔到這裡，或點一下選擇檔案';
    dzSub.textContent = '支援 .epub / .txt（拖入 .ttf / .otf 字體檔會自動切到換字體模式）';
  } else {
    dzTitle.textContent = '拖放字體檔到這裡，或點一下選擇字體';
    dzSub.textContent = '支援 .ttf / .otf / .woff2（拖入 .epub / .txt 會自動切回簡轉繁模式）';
  }

  if (!isConvert) {
    updateFontWorkspaceUI();
  }
}

function renderAllConvertSections() {
  renderStepPills();
  renderStep1();
  renderStep2();
  renderCoverSection();
  renderStep4Validation();
  renderStep5Download();
}

function renderStepPills() {
  const hasBook = Boolean(state.book);
  const hasResult = Boolean(state.result);
  const p1 = document.getElementById('pill-1')!;
  const p2 = document.getElementById('pill-2')!;
  const p3 = document.getElementById('pill-3')!;
  const p4 = document.getElementById('pill-4')!;
  const p5 = document.getElementById('pill-5')!;

  p1.className = `step-pill ${hasBook ? 'completed' : 'current'}`;
  p1.textContent = hasBook ? '1 選書 ✓' : '1 選書';

  p2.className = `step-pill ${hasBook ? 'completed' : ''}`;
  p2.textContent = hasBook ? '2 排版 ✓' : '2 排版';

  p3.className = `step-pill ${hasBook ? 'completed' : ''}`;
  p3.textContent = hasBook ? '3 封面 ✓' : '3 封面';

  p4.className = `step-pill ${hasBook && state.analysis?.kindlePreview.allPassed ? 'completed' : hasBook ? 'current' : ''}`;
  p4.textContent = hasBook ? '4 校驗 ✓' : '4 校驗';

  p5.className = `step-pill ${hasResult ? 'completed' : hasBook ? 'current' : ''}`;
  p5.textContent = hasResult ? '5 下載 ✓' : '5 下載';
}

function renderStep1() {
  const statusEl = document.getElementById('book-file-status')!;
  if (state.book) {
    const typeLabel = state.book.sourceType.toUpperCase();
    const verticalTag =
      state.book.epubInfo?.hasExistingVerticalCss
        ? ' · 原書已含直排 CSS'
        : state.book.sourceType === 'epub'
          ? ' · 原書為橫排 EPUB'
          : '';
    statusEl.innerHTML = `已載入 <strong>${escapeHtml(state.book.fileName)}</strong>（${typeLabel} · ${formatBytes(state.book.fileSize)} · 共 ${state.book.chapters.length} 章${verticalTag}）`;
  } else {
    statusEl.textContent = '未選擇任何檔案 · 支援 .epub / .txt，只在本機處理，不上傳';
  }

  // Toggle pills
  const s2t = document.getElementById('toggle-s2t')!;
  s2t.classList.toggle('active', state.options.convertToTraditional);
  s2t.textContent = state.options.convertToTraditional
    ? state.options.useTaiwanPhrases
      ? '簡轉繁 ✓ 台灣用詞'
      : '簡轉繁 ✓ 僅轉字形'
    : '簡轉繁（已關閉）';

  const punct = document.getElementById('toggle-punct')!;
  punct.classList.toggle('active', state.options.convertTaiwanPunctuation);
  punct.textContent = state.options.convertTaiwanPunctuation ? '台灣標點 ✓' : '台灣標點（已關閉）';

  const brk = document.getElementById('toggle-breaks')!;
  brk.classList.toggle('active', state.options.fixLineBreaksAndChapters);
  brk.textContent = state.options.fixLineBreaksAndChapters
    ? '修正斷行與章節標題 ✓'
    : '修正斷行與章節標題（已關閉）';

  // Quick layout summary line
  const summaryEl = document.getElementById('step1-layout-summary')!;
  const isVertical = state.options.direction === 'vertical';
  const showKindleBadge =
    isVertical && state.options.outputFormat === 'epub' && state.options.kindleRecipe.enabled;
  summaryEl.innerHTML = `
    <span>排版：<strong>${isVertical ? '直排' : '橫排'}</strong>${isVertical ? '（預設，繁字工房的特色）' : ''}</span>
    <button type="button" class="btn-link" id="btn-quick-flip-dir">${isVertical ? '改橫排' : '改回直排'}</button>
    ${showKindleBadge ? '<span class="kindle-inline-badge">Kindle 直排配方 ✓</span>' : ''}
  `;
  document.getElementById('btn-quick-flip-dir')?.addEventListener('click', () => {
    state.options.direction = state.options.direction === 'vertical' ? 'horizontal' : 'vertical';
    onOptionsChanged();
  });
}

function renderStep2() {
  document.querySelectorAll<HTMLButtonElement>('#format-choices .choice-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.format === state.options.outputFormat);
  });
  document.querySelectorAll<HTMLButtonElement>('#direction-choices .choice-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dir === state.options.direction);
  });

  const isEpubVertical =
    state.options.outputFormat === 'epub' && state.options.direction === 'vertical';
  const kindleBox = document.getElementById('kindle-recipe-box')!;
  kindleBox.classList.toggle('hidden', !isEpubVertical);
  kindleBox.classList.toggle('muted', !state.options.kindleRecipe.enabled);

  const chkKindle = document.getElementById('chk-kindle-recipe') as HTMLInputElement;
  chkKindle.checked = state.options.kindleRecipe.enabled;
  document.getElementById('lbl-kindle-status')!.textContent = state.options.kindleRecipe.enabled
    ? '已啟用（送 Kindle 推薦）'
    : '已關閉（改用一般 vertical-rl meta）';

  const chipsEl = document.getElementById('kindle-recipe-chips')!;
  if (state.options.kindleRecipe.enabled) {
    chipsEl.innerHTML = `
      <span class="recipe-chip">${state.options.kindleRecipe.keepSpineRtl ? '✓' : '○'} spine 保留 <code>rtl</code></span>
      <span class="recipe-chip">${state.options.kindleRecipe.addHorizontalRlMeta ? '✓' : '○'} 加 <code>horizontal-rl</code> meta</span>
      <span class="recipe-chip">${state.options.kindleRecipe.setLanguageZhHant ? '✓' : '○'} 語言 <code>zh-hant</code></span>
      <span class="recipe-chip">${state.options.kindleRecipe.keepVerticalCssUntouched ? '✓' : '○'} CSS 直排不動</span>
    `;
  } else {
    chipsEl.innerHTML = `<span class="recipe-chip">一般 EPUB 3 直排設定（<code>primary-writing-mode="vertical-rl"</code>）</span>`;
  }

  const notesEl = document.getElementById('step2-notes')!;
  const fmtUpper = state.options.outputFormat.toUpperCase();
  const dirLabel = state.options.direction === 'vertical' ? '直排' : '橫排';

  if (state.options.outputFormat === 'epub') {
    const recipeNote = isEpubVertical && state.options.kindleRecipe.enabled
      ? ' · 送 Kindle 直排配方（spine rtl / horizontal-rl / zh-hant / CSS 直排不動）'
      : '';
    notesEl.innerHTML = `
      <p>字級、字體在閱讀器上調。</p>
      <p>目前：<strong>${fmtUpper} · ${dirLabel}${recipeNote}</strong></p>
      <p>EPUB 直排書：字體、字級、行距用閱讀器自己的設定。原書若已有直排 CSS 會完整保留不動；閱讀器不支援直排時會降級顯示成橫排，文字仍是台灣繁體。</p>
    `;
  } else if (state.options.outputFormat === 'txt') {
    notesEl.innerHTML = `
      <p>目前：<strong>TXT 純文字（UTF-8）</strong> · 已套用簡轉繁、台灣標點與章節整理。</p>
      <p>適合匯入其他排版工具或純文字閱讀器使用。</p>
    `;
  } else {
    notesEl.innerHTML = `
      <p>目前：<strong>PDF 列印版面 · ${dirLabel} · ${state.options.layout.pageSize.toUpperCase()}</strong></p>
      <p>轉換後會產生乾淨的直排／橫排列印 HTML，可直接用瀏覽器「列印 → 另存為 PDF」產出成品。</p>
    `;
  }
}

function renderCoverSection() {
  const keepBtn = document.getElementById('btn-cover-keep')!;
  const hasOriginalCover = Boolean(state.book?.epubInfo?.hasOriginalCover);
  keepBtn.classList.toggle('hidden', !hasOriginalCover);

  document.querySelectorAll<HTMLButtonElement>('#cover-mode-choices .choice-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cover === state.options.coverMode);
  });

  const container = document.getElementById('cover-workspace-container')!;
  if (!state.book) {
    container.innerHTML = `<p class="empty-hint" style="margin:12px 0 0;">選好書，這裡會顯示封面預覽（可自動產生繁體直排書封，或上傳本機圖片）。</p>`;
    return;
  }

  const title = state.analysis?.convertedTitle || state.book.title;
  const author = state.analysis?.convertedAuthor || state.book.author;

  if (state.options.coverMode === 'keep' && state.book.epubInfo?.originalCoverDataUrl) {
    container.innerHTML = `
      <div class="cover-workspace">
        <div class="cover-canvas-frame">
          <img src="${state.book.epubInfo.originalCoverDataUrl}" alt="原書封面" />
        </div>
        <div class="cover-controls">
          <p style="margin:0;font-size:0.88rem;"><strong>保留原書封面</strong></p>
          <p style="margin:0;font-size:0.82rem;color:var(--ink-secondary);">轉換時將完整保留原始 EPUB 內的封面圖片與設定。</p>
        </div>
      </div>
    `;
    return;
  }

  if (state.options.coverMode === 'upload') {
    container.innerHTML = `
      <div class="cover-workspace">
        <div class="cover-canvas-frame">
          ${
            state.options.uploadedCoverDataUrl
              ? `<img src="${state.options.uploadedCoverDataUrl}" alt="自訂封面預覽" />`
              : `<span style="font-size:0.8rem;color:var(--ink-muted);padding:12px;text-align:center;">尚未選擇圖片</span>`
          }
        </div>
        <div class="cover-controls">
          <p style="margin:0;font-size:0.86rem;color:var(--ink-secondary);">選擇一張本機 JPG / PNG / WebP 圖片作為電子書封面（建議 2:3 比例）。</p>
          <div>
            <button type="button" class="btn-secondary" id="btn-choose-cover-img">選擇封面圖片</button>
          </div>
        </div>
      </div>
    `;
    document.getElementById('btn-choose-cover-img')?.addEventListener('click', () => {
      (document.getElementById('cover-file-input') as HTMLInputElement).click();
    });
    return;
  }

  // Auto-generated canvas cover
  const themeSwatchesHtml = (Object.keys(COVER_THEMES) as CoverTheme[])
    .map((key) => {
      const t = COVER_THEMES[key];
      return `
        <button type="button" class="swatch-btn ${state.options.coverTheme === key ? 'active' : ''}" data-theme="${key}">
          <span class="swatch-dot" style="background:${t.bg};"></span>
          <span>${t.name}</span>
        </button>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="cover-workspace">
      <div class="cover-canvas-frame">
        <canvas id="cover-preview-canvas" width="420" height="630"></canvas>
      </div>
      <div class="cover-controls">
        <p style="margin:0;font-size:0.86rem;"><strong>自動產生直排書封</strong></p>
        <p style="margin:0;font-size:0.82rem;color:var(--ink-secondary);">書名：${escapeHtml(title)}${author ? ` · 作者：${escapeHtml(author)}` : ''}</p>
        <div class="theme-swatches">${themeSwatchesHtml}</div>
      </div>
    </div>
  `;

  const canvas = document.getElementById('cover-preview-canvas') as HTMLCanvasElement | null;
  if (canvas) {
    renderCoverToCanvas(canvas, {
      title,
      author,
      theme: state.options.coverTheme,
    });
  }

  container.querySelectorAll<HTMLButtonElement>('.swatch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.options.coverTheme = btn.dataset.theme as CoverTheme;
      renderCoverSection();
    });
  });
}

function renderStep4Validation() {
  const container = document.getElementById('validation-content')!;
  if (!state.book || !state.analysis) {
    container.innerHTML = `<p class="empty-hint">選好書，這裡會列出讀到幾章、改了什麼、Kindle 直排配方即時檢查、和一字多種繁體寫法的地方（附例句）。</p>`;
    return;
  }

  const { stats, kindlePreview, previewChapters, ambiguousItems } = state.analysis;

  // 1. Stats Strip
  const statsHtml = `
    <div class="stats-strip">
      <div class="stat-tile">
        <div class="stat-num">${stats.chapterCount}</div>
        <div class="stat-label">偵測章節數</div>
      </div>
      <div class="stat-tile">
        <div class="stat-num">${stats.totalChars.toLocaleString()}</div>
        <div class="stat-label">總字數</div>
      </div>
      <div class="stat-tile">
        <div class="stat-num">${stats.changedChars.toLocaleString()}</div>
        <div class="stat-label">簡轉繁字元</div>
      </div>
      <div class="stat-tile">
        <div class="stat-num">${stats.punctuationFixes.toLocaleString()}</div>
        <div class="stat-label">台灣標點修正</div>
      </div>
      ${
        stats.customDictHits > 0
          ? `<div class="stat-tile"><div class="stat-num">${stats.customDictHits}</div><div class="stat-label">自訂字典套用</div></div>`
          : `<div class="stat-tile"><div class="stat-num">${stats.imageCount}</div><div class="stat-label">原書保留圖片</div></div>`
      }
    </div>
  `;

  // 2. Kindle Vertical Recipe Audit Panel (shown when outputFormat === 'epub')
  let kindleAuditHtml = '';
  if (state.options.outputFormat === 'epub') {
    const itemsHtml = kindlePreview.items
      .map(
        (item) => `
          <div class="audit-row">
            <span class="audit-icon ${item.passed ? 'pass' : 'fail'}">${item.passed ? '✓' : '!'}</span>
            <div class="audit-meta">
              <div class="audit-name">${escapeHtml(item.label)}</div>
              <div class="audit-code">${escapeHtml(item.actual)}</div>
              <div class="audit-detail">${escapeHtml(item.detail)}</div>
            </div>
          </div>
        `,
      )
      .join('');

    kindleAuditHtml = `
      <div class="audit-panel" id="kindle-audit-panel">
        <div class="audit-head">
          <span class="audit-title">Kindle 直排配方把關檢查</span>
          <span class="audit-badge ${kindlePreview.allPassed ? '' : 'warn'}">
            ${kindlePreview.allPassed ? '4/4 全部符合配方' : '請確認設定'}
          </span>
        </div>
        <div class="audit-list">${itemsHtml}</div>
        <details class="code-details">
          <summary>檢視輸出 content.opf 與 CSS 處理摘要</summary>
          <p style="font-size:0.78rem;color:var(--ink-secondary);margin:8px 0 4px;">CSS 策略：${escapeHtml(kindlePreview.cssSummary)}</p>
          <pre class="code-block" id="opf-preview-code">${escapeHtml(kindlePreview.opfSnippet)}</pre>
        </details>
      </div>
    `;
  }

  // 3. E-Ink Live Vertical / Horizontal Reading Preview
  let readerPreviewHtml = '';
  if (previewChapters.length > 0) {
    const ch = previewChapters[state.previewChapterIdx] ?? previewChapters[0];
    const chOptions = previewChapters
      .map(
        (c, idx) =>
          `<option value="${idx}" ${idx === state.previewChapterIdx ? 'selected' : ''}>${escapeHtml(c.title)}</option>`,
      )
      .join('');

    readerPreviewHtml = `
      <div class="reader-preview-wrap">
        <div class="reader-preview-bar">
          <span class="reader-preview-label">內文轉換即時試閱（${state.options.direction === 'vertical' ? '直排由右至左' : '橫排由左至右'}）</span>
          ${
            previewChapters.length > 1
              ? `<select id="sel-preview-ch" style="padding:3px 8px;border:1px solid var(--border-strong);border-radius:6px;background:var(--bg-surface);font-size:0.8rem;">${chOptions}</select>`
              : ''
          }
        </div>
        <div class="reader-screen ${state.options.direction}" id="reader-preview-screen">
          <h3>${escapeHtml(ch.title)}</h3>
          ${ch.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
        </div>
      </div>
    `;
  }

  // 4. Ambiguous Characters (一簡對多繁)
  let ambiguousHtml = '';
  if (ambiguousItems.length > 0) {
    const topItems = ambiguousItems.slice(0, 8);
    const cards = topItems
      .map(
        (item) => `
          <div class="ambiguous-card">
            <div class="ambiguous-head">
              <span class="ambiguous-char">「${escapeHtml(item.simplified)}」→ ${escapeHtml(item.candidates.join(' / '))}</span>
              <span class="ambiguous-count">出現 ${item.count} 處</span>
            </div>
            <div class="ambiguous-note" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span>${escapeHtml(item.note)}</span>
              <button type="button" class="btn-link btn-quick-dict" data-simp="${escapeHtml(item.simplified)}" data-cand="${escapeHtml(item.candidates[0] ?? item.simplified)}" style="font-size:0.75rem;white-space:nowrap;">+ 加入自訂字典</button>
            </div>
            ${item.examples
              .slice(0, 2)
              .map(
                (ex) => `
                  <div class="ambiguous-example">
                    <div class="ex-after">轉後：${escapeHtml(ex.after)}</div>
                    <div class="ex-before">原文（${escapeHtml(ex.chapterTitle)}）：${escapeHtml(ex.before)}</div>
                  </div>
                `,
              )
              .join('')}
          </div>
        `,
      )
      .join('');

    ambiguousHtml = `
      <div class="ambiguous-block">
        <p class="ambiguous-title">一字多種繁體寫法抽查（共偵測 ${ambiguousItems.length} 組常見多繁字，附本書例句）</p>
        <div class="ambiguous-grid">${cards}</div>
      </div>
    `;
  } else {
    ambiguousHtml = `<p class="empty-hint" style="margin-bottom:0;">未偵測到常見一簡對多繁易混字，或已為繁體原文。</p>`;
  }

  container.innerHTML = statsHtml + kindleAuditHtml + readerPreviewHtml + ambiguousHtml;

  // Bind quick-add custom dictionary buttons
  container.querySelectorAll<HTMLButtonElement>('.btn-quick-dict').forEach((btn) => {
    btn.addEventListener('click', () => {
      const simp = btn.dataset.simp ?? '';
      const cand = btn.dataset.cand ?? simp;
      const details = document.getElementById('acc-dict') as HTMLDetailsElement | null;
      const textarea = document.getElementById('txt-custom-dict') as HTMLTextAreaElement | null;
      if (details) details.open = true;
      if (textarea) {
        const prefix = textarea.value.trim() ? `${textarea.value.trimEnd()}\n` : '';
        const template = `${simp}>${cand}`;
        textarea.value = `${prefix}${template}`;
        state.options.customDictionaryText = textarea.value;
        textarea.focus();
        textarea.setSelectionRange(prefix.length, textarea.value.length);
      }
    });
  });

  // Bind preview chapter selector
  const selCh = document.getElementById('sel-preview-ch') as HTMLSelectElement | null;
  selCh?.addEventListener('change', () => {
    state.previewChapterIdx = Number(selCh.value);
    renderStep4Validation();
  });

  // Scroll vertical preview to the right edge (start of vertical RTL text)
  const screen = document.getElementById('reader-preview-screen');
  if (screen && state.options.direction === 'vertical') {
    screen.scrollLeft = screen.scrollWidth;
  }
}

function renderStep5Download() {
  const startBtn = document.getElementById('btn-start-convert') as HTMLButtonElement;
  const cancelBtn = document.getElementById('btn-cancel-convert') as HTMLButtonElement;
  const progressBox = document.getElementById('progress-box')!;
  const resultBox = document.getElementById('result-box')!;

  startBtn.disabled = !state.book || state.isConverting;
  cancelBtn.disabled = !state.isConverting;

  if (state.isConverting) {
    progressBox.classList.remove('hidden');
    (document.getElementById('progress-fill') as HTMLElement).style.width = `${state.progressPercent}%`;
    document.getElementById('progress-text')!.textContent = state.progressMessage;
  } else {
    progressBox.classList.add('hidden');
  }

  if (!state.result) {
    resultBox.classList.add('hidden');
    resultBox.innerHTML = '';
    return;
  }

  const res = state.result;
  resultBox.classList.remove('hidden');
  const kindleSummaryLine = res.kindleReport
    ? res.kindleReport.allPassed
      ? ' · Kindle 直排配方 4/4 驗證通過 ✓'
      : ' · 請留意 Kindle 配方校驗結果'
    : '';

  resultBox.innerHTML = `
    <div class="result-card">
      <div class="result-head">
        <span class="result-title">✓ 轉換完成，已開始下載至「下載（Downloads）」資料夾</span>
        <span style="font-size:0.78rem;color:var(--ink-muted);">${formatBytes(res.blob.size)}</span>
      </div>
      <p class="result-meta">
        檔案名稱：<strong>${escapeHtml(res.outputFileName)}</strong><br/>
        共處理 ${res.stats.chapterCount} 章、簡轉繁 ${res.stats.changedChars.toLocaleString()} 字、標點修正 ${res.stats.punctuationFixes.toLocaleString()} 處${kindleSummaryLine}
      </p>
      <div class="result-actions">
        <button type="button" class="btn-primary" id="btn-redownload">重新下載檔案</button>
        ${
          res.printableHtml
            ? `<button type="button" class="btn-secondary" id="btn-open-print">開啟列印視窗（另存 PDF）</button>`
            : ''
        }
      </div>
      ${
        res.generatedOpfXml
          ? `
            <details class="code-details" style="margin-top:12px;">
              <summary>檢視本次實際寫入 EPUB 的完整 content.opf</summary>
              <pre class="code-block">${escapeHtml(res.generatedOpfXml)}</pre>
            </details>
          `
          : ''
      }
    </div>
  `;

  document.getElementById('btn-redownload')?.addEventListener('click', () => {
    triggerBlobDownload(res.blob, res.outputFileName);
  });

  document.getElementById('btn-open-print')?.addEventListener('click', () => {
    if (!res.printableHtml) return;
    const win = window.open('', '_blank');
    if (win) {
      win.document.write(res.printableHtml);
      win.document.close();
      setTimeout(() => win.print(), 300);
    }
  });
}

async function runConversion() {
  if (!state.book || state.isConverting) return;
  setGlobalError(null);
  state.isConverting = true;
  state.progressPercent = 2;
  state.progressMessage = '正在初始化轉換…';
  state.result = null;
  state.abortController = new AbortController();
  renderStep5Download();

  try {
    const result = await convertBook(
      state.book,
      state.options,
      (pct, msg) => {
        state.progressPercent = pct;
        state.progressMessage = msg;
        renderStep5Download();
      },
      state.abortController.signal,
    );
    state.result = result;
    triggerBlobDownload(result.blob, result.outputFileName);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      setGlobalError('已取消轉換作業。');
    } else {
      setGlobalError(err instanceof Error ? err.message : '轉換過程發生錯誤');
    }
  } finally {
    state.isConverting = false;
    state.abortController = null;
    renderStepPills();
    renderStep5Download();
  }
}

function updateFontWorkspaceUI() {
  const status = document.getElementById('font-file-status')!;
  const dlBtn = document.getElementById('btn-download-font-zip') as HTMLButtonElement;
  const preview = document.getElementById('font-preview-box') as HTMLElement;

  if (state.fontFile) {
    status.innerHTML = `已載入 <strong>${escapeHtml(state.fontFile.file.name)}</strong>（${formatBytes(state.fontFile.sizeBytes)}）`;
    dlBtn.disabled = false;
    preview.style.fontFamily = `"${state.fontFile.familyName}", var(--font-serif)`;
  } else {
    status.textContent = '尚未載入字體 · 目前以預設明體示範直排效果';
    dlBtn.disabled = true;
    preview.style.fontFamily = 'var(--font-serif)';
  }

  document.querySelectorAll<HTMLButtonElement>('#font-dir-choices .choice-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fdir === state.fontDirection);
  });
  document.querySelectorAll<HTMLButtonElement>('#font-target-choices .choice-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.target === state.fontReaderTarget);
  });

  preview.classList.toggle('vertical', state.fontDirection === 'vertical');
  preview.classList.toggle('horizontal', state.fontDirection === 'horizontal');
  preview.style.writingMode = state.fontDirection === 'vertical' ? 'vertical-rl' : 'horizontal-tb';
  preview.style.fontSize = `${state.fontSizePx}px`;
  preview.style.lineHeight = String(state.fontLineHeight);

  document.getElementById('font-size-val')!.textContent = String(state.fontSizePx);
  document.getElementById('font-lh-val')!.textContent = state.fontLineHeight.toFixed(2);
}

// Boot application
mountShell();
bindEvents();
renderAllConvertSections();
updateFontWorkspaceUI();
