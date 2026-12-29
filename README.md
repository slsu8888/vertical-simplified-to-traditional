# 繁字工房 — 繁體直排電子書工坊（內建 Kindle 直排配方）

純瀏覽器本機運算的繁體直排電子書轉換工具，檔案不上傳伺服器，支援 `.epub` 與 `.txt` 簡轉繁（OpenCC 台灣用詞）、台灣標點正規化、直排書封產生、一簡對多繁校驗，以及專為 **Send to Kindle** 最佳化的直排 EPUB 配方。

🌐 **線上版本（GitHub Pages）**：https://slsu8888.github.io/vertical-simplified-to-traditional/

## 直排書送 Kindle 配方

在輸出格式選擇 **EPUB**、方向選擇 **直排** 時，預設自動套用以下四項設定（並可在步驟 ④「校驗與把關」即時檢查產出的 `content.opf` 與 CSS）：

1. **`spine` 保留 `rtl`**：`<spine ... page-progression-direction="rtl">`，維持右向左直排翻頁。
2. **加 `horizontal-rl` meta**：寫入 `<meta name="primary-writing-mode" content="horizontal-rl"/>`（並移除衝突的 `vertical-rl` meta）。
3. **語言 `zh-hant`**：設定 `<dc:language>zh-hant</dc:language>` 與章節 `<html lang="zh-hant" xml:lang="zh-hant">`。
4. **CSS 直排不動**：若來源 EPUB 已含 `writing-mode: vertical-rl` 直排樣式，完整保留原始 CSS 檔不做覆寫；僅於來源為純文字或橫排書時補上乾淨的標準直排 CSS。

## 本機開發

```bash
npm install
npm run dev
```

執行測試與建置：

```bash
npm test
npm run build
```
