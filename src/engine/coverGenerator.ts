import type { CoverTheme } from '../types.ts';

interface ThemePalette {
  name: string;
  bg: string;
  bgAccent: string;
  frame: string;
  titleInk: string;
  authorInk: string;
  sealBg: string;
  sealInk: string;
}

export const COVER_THEMES: Record<CoverTheme, ThemePalette> = {
  xuan: {
    name: '宣紙素雅',
    bg: '#f4f0e6',
    bgAccent: '#ebe5d6',
    frame: '#8c8370',
    titleInk: '#1f241f',
    authorInk: '#5c5b52',
    sealBg: '#9e3b2f',
    sealInk: '#f8f4ec',
  },
  ink: {
    name: '松煙古墨',
    bg: '#232824',
    bgAccent: '#2c332d',
    frame: '#7d8576',
    titleInk: '#f2eee4',
    authorInk: '#b7b5a8',
    sealBg: '#a84437',
    sealInk: '#f7f3eb',
  },
  celadon: {
    name: '青瓷竹韻',
    bg: '#e5ece4',
    bgAccent: '#d6e1d4',
    frame: '#5d735b',
    titleInk: '#1f2d20',
    authorInk: '#4d5f4c',
    sealBg: '#984034',
    sealInk: '#f7f5ef',
  },
  terracotta: {
    name: '赤陶藏書',
    bg: '#7d4b3a',
    bgAccent: '#6c3f30',
    frame: '#d7be9e',
    titleInk: '#f9f4ea',
    authorInk: '#e3d2bc',
    sealBg: '#3a241d',
    sealInk: '#f5e8d6',
  },
};

/**
 * Draw a bookish vertical Traditional Chinese cover onto a canvas.
 */
export function renderCoverToCanvas(
  canvas: HTMLCanvasElement,
  params: {
    title: string;
    author: string;
    theme: CoverTheme;
    badgeText?: string;
  },
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const width = canvas.width;
  const height = canvas.height;
  const palette = COVER_THEMES[params.theme] ?? COVER_THEMES.xuan;

  // Base paper background
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle vertical spine band on the right edge (for RTL traditional binding look)
  const spineW = Math.round(width * 0.085);
  ctx.fillStyle = palette.bgAccent;
  ctx.fillRect(width - spineW, 0, spineW, height);

  // Subtle thread-binding stitch lines on right edge
  ctx.strokeStyle = palette.frame;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = Math.max(1, width * 0.002);
  ctx.beginPath();
  ctx.moveTo(width - spineW, 0);
  ctx.lineTo(width - spineW, height);
  ctx.stroke();

  // Outer & inner decorative frame
  ctx.globalAlpha = 0.55;
  const pad = Math.round(width * 0.075);
  const frameRight = width - spineW - Math.round(width * 0.045);
  const frameW = frameRight - pad;
  const frameH = height - pad * 2;
  ctx.lineWidth = Math.max(1.5, width * 0.003);
  ctx.strokeRect(pad, pad, frameW, frameH);

  ctx.globalAlpha = 0.28;
  const innerPad = Math.round(width * 0.014);
  ctx.lineWidth = Math.max(1, width * 0.0015);
  ctx.strokeRect(pad + innerPad, pad + innerPad, frameW - innerPad * 2, frameH - innerPad * 2);
  ctx.globalAlpha = 1;

  // Title rendered vertically (right-to-left columns), splitting cleanly on ： / : when present
  const cleanTitle = (params.title || '未命名書冊').trim();
  const rawSegments = cleanTitle
    .split(/[：:]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const cols: string[][] = [];
  const maxCharsPerCol = 8;
  for (const seg of rawSegments) {
    const chars = Array.from(seg);
    for (let i = 0; i < chars.length; i += maxCharsPerCol) {
      cols.push(chars.slice(i, i + maxCharsPerCol));
    }
  }
  if (cols.length === 0) cols.push(Array.from('未命名書冊'));

  const longestCol = Math.max(...cols.map((c) => c.length));
  const usableH = frameH * 0.72;
  const maxFontByHeight = Math.floor(usableH / Math.max(longestCol * 1.28, 1));
  const baseFont = Math.round(
    width * (cols.length === 1 && longestCol <= 6 ? 0.092 : cols.length <= 2 ? 0.074 : 0.06),
  );
  const fontSize = Math.max(18, Math.min(baseFont, maxFontByHeight));
  const charStep = Math.round(fontSize * 1.26);
  const colStep = Math.round(fontSize * 1.56);

  const startX = frameRight - Math.round(frameW * 0.22);
  const startY = pad + Math.round(frameH * 0.14);

  ctx.fillStyle = palette.titleInk;
  ctx.font = `600 ${fontSize}px "Noto Serif TC", "Source Han Serif TC", "Songti TC", "PMingLiU", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  cols.forEach((col, colIdx) => {
    const x = startX - colIdx * colStep;
    const isSubtitleCol = rawSegments.length > 1 && colIdx > 0;
    const colFont = isSubtitleCol ? Math.round(fontSize * 0.84) : fontSize;
    const step = Math.round(colFont * 1.26);
    ctx.font = `${isSubtitleCol ? 500 : 600} ${colFont}px "Noto Serif TC", "Source Han Serif TC", "Songti TC", "PMingLiU", serif`;
    ctx.fillStyle = isSubtitleCol ? palette.authorInk : palette.titleInk;
    col.forEach((ch, rowIdx) => {
      const y = startY + (isSubtitleCol ? Math.round(charStep * 0.6) : 0) + rowIdx * step;
      if (y < height - pad - colFont) {
        drawVerticalChar(ctx, ch, x, y);
      }
    });
  });

  // Author vertically on lower-left side
  const cleanAuthor = (params.author || '').trim();
  if (cleanAuthor) {
    const authorSize = Math.round(width * 0.038);
    const authorStep = Math.round(authorSize * 1.24);
    const authorX = pad + Math.round(frameW * 0.2);
    const authorChars = Array.from(cleanAuthor).slice(0, 16);
    const authorBottomY = height - pad - Math.round(frameH * 0.13);
    const authorStartY = authorBottomY - (authorChars.length - 1) * authorStep;

    ctx.fillStyle = palette.authorInk;
    ctx.font = `400 ${authorSize}px "Noto Serif TC", "Source Han Serif TC", serif`;
    authorChars.forEach((ch, i) => {
      drawVerticalChar(ctx, ch, authorX, authorStartY + i * authorStep);
    });
  }

  // Traditional crimson seal stamp in bottom-left
  const sealSize = Math.round(width * 0.068);
  const sealX = pad + Math.round(frameW * 0.085);
  const sealY = height - pad - Math.round(frameH * 0.095) - sealSize;
  ctx.fillStyle = palette.sealBg;
  roundRect(ctx, sealX, sealY, sealSize, sealSize, Math.round(sealSize * 0.12));
  ctx.fill();

  ctx.fillStyle = palette.sealInk;
  ctx.font = `700 ${Math.round(sealSize * 0.56)}px "Noto Serif TC", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(params.badgeText || '繁', sealX + sealSize / 2, sealY + sealSize / 2 + 1);
}

function drawVerticalChar(ctx: CanvasRenderingContext2D, ch: string, x: number, y: number) {
  // Rotate Latin letters / punctuation dashes 90deg clockwise for natural vertical layout
  if (/[A-Za-z0-9\-—–:：()（）《》〈〉「」『』]/.test(ch)) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.PI / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
  } else {
    ctx.fillText(ch, x, y);
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function generateCoverBlob(params: {
  title: string;
  author: string;
  theme: CoverTheme;
}): Promise<{ blob: Blob; mediaType: string; extension: string }> {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 1350;
  renderCoverToCanvas(canvas, params);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('無法產生封面圖片'));
          return;
        }
        resolve({ blob, mediaType: 'image/jpeg', extension: 'jpg' });
      },
      'image/jpeg',
      0.92,
    );
  });
}
