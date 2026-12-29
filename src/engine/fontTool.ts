import JSZip from 'jszip';

export interface LoadedFontFile {
  file: File;
  familyName: string;
  extension: string;
  sizeBytes: number;
  objectUrl: string;
}

export type ReaderTarget = 'kindle' | 'kobo' | 'boox';

export async function loadCustomFont(file: File): Promise<LoadedFontFile> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!['ttf', 'otf', 'woff2', 'woff'].includes(ext)) {
    throw new Error('請選擇 .ttf、.otf 或 .woff2 字體檔案。');
  }

  const uniqueFamily = `PreviewFont_${Date.now()}`;
  const objectUrl = URL.createObjectURL(file);

  if (typeof FontFace !== 'undefined') {
    const buf = await file.arrayBuffer();
    const face = new FontFace(uniqueFamily, buf);
    await face.load();
    document.fonts.add(face);
  }

  return {
    file,
    familyName: uniqueFamily,
    extension: ext,
    sizeBytes: file.size,
    objectUrl,
  };
}

export async function packageReaderFontZip(
  font: LoadedFontFile,
  target: ReaderTarget,
  customDisplayName: string,
): Promise<{ blob: Blob; fileName: string }> {
  const zip = new JSZip();
  const safeName = (customDisplayName.trim() || font.file.name.replace(/\.[^.]+$/, '')).replace(
    /[\\/:*?"<>|]/g,
    '_',
  );
  const targetFontFileName = `${safeName}.${font.extension}`;
  const fontBytes = await font.file.arrayBuffer();

  const folder = target === 'boox' ? 'Fonts' : 'fonts';
  zip.file(`${folder}/${targetFontFileName}`, fontBytes);

  const guideByTarget: Record<ReaderTarget, string> = {
    kindle: `Kindle 自訂字體安裝說明
========================
1. 使用 USB 傳輸線將 Kindle 連接到電腦。
2. 開啟 Kindle 根目錄下的 fonts 資料夾（若沒有請自行建立）。
3. 將本壓縮包內 fonts/${targetFontFileName} 複製進 Kindle 的 fonts 資料夾。
4. 安全退出 Kindle，打開繁體直排 EPUB（請確認已用本工具套用 Kindle 直排配方）。
5. 點選頁面頂部「Aa」→「字型」→「字體系列」即可選擇「${safeName}」。

提醒：Kindle 支援 TTF 與 OTF 字體（建議優先使用 TTF/OTF，不支援 WOFF2）。`,
    kobo: `Kobo 自訂字體安裝說明
======================
1. 使用 USB 傳輸線將 Kobo 連接到電腦。
2. 在 Kobo 根目錄建立或開啟 fonts 資料夾。
3. 將本壓縮包內 fonts/${targetFontFileName} 複製進去。
4. 安全退出並重新開啟書籍，在字體選單中挑選「${safeName}」。`,
    boox: `Boox / Readmoo / Android 閱讀器字體安裝說明
============================================
1. 將閱讀器連接電腦，開啟內部儲存空間根目錄下的 Fonts 資料夾。
2. 將 Fonts/${targetFontFileName} 複製進去。
3. 在閱讀器版面設定中重新整理字體清單即可套用「${safeName}」。`,
  };

  zip.file('README_安裝說明.txt', guideByTarget[target]);

  const blob = await zip.generateAsync({ type: 'blob' });
  return {
    blob,
    fileName: `${safeName}_${target}_fonts.zip`,
  };
}
