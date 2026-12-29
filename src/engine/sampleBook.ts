import JSZip from 'jszip';

export const SAMPLE_TXT_FILENAME = '墨香书屋笔记_简体示例.txt';

export const SAMPLE_TXT_CONTENT = `书名：墨香书屋笔记
作者：林清河

第一章 雨夜旧书店

深秋的雨一直下个不停，我推开巷口那家旧书店的木门，柜台后面的老板正低头整理着刚收来的线装书。
"外头雨这么大，先喝杯热茶暖暖身子吧！"老板笑着说，顺手递来一只温热的瓷杯。
"谢谢，我只是想来找几本关于印刷历史和电子书排版的资料……"我抹掉头发上的雨水，环顾着高耸的书架。

书架最里面摆着几台老式电子阅读器，旁边贴着手写的纸条——"好书值得用最舒服的字体慢慢读"。
现在互联网上的软件和视频虽然方便，信息唾手可得，但真正静下心来阅读长篇文字时，我还是最喜欢纸张般的墨水屏质感。

第二章 竖排与台湾标点的讲究

"你发现没有？"老板指着桌上一本泛黄的竖排繁体书说，"同样一句话，换成竖排、加上‘书名号’和正规引号，阅读节奏立刻就不一样了。"
我凑近细看，书页里记录着从雕版印刷到现代电子书的演变：
一、字符不仅要从简体转成繁体，软件、硬件、数据、内存、视频这些词汇，也要符合台湾读者的日常用语习惯。
二、中文引号要改成「」与『』，省略号统一为六个点……破折号用全角——这样在竖排阅读器上才不会歪斜。
三、遇到像"干面"、"皇后"、"发现头发"、"范先生的规范"这类一简对多繁的字词，转换后最好再校对一遍。

窗外雨声渐歇，我在笔记本里记下这一段话：
直排书送进 Kindle，记得保留 spine 的 rtl，加上 horizontal-rl meta，语言设为 zh-hant，而且原本的 CSS 直排千万别乱动。

尾声 回到纸页之间

离开书店时，夜风带着微凉的松木香气。我把转换好的直排繁体书传进阅读器，向右轻翻一页，墨色清润如纸，故事正缓缓展开。
`;

/**
 * Generates a realistic in-memory Simplified Chinese vertical EPUB
 * (with existing writing-mode: vertical-rl CSS, zh-CN language, and primary-writing-mode="vertical-rl")
 * so users can test the exact Kindle vertical recipe transformation in one click.
 */
export async function createSampleVerticalEpubFile(): Promise<File> {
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

  // Original vertical CSS that MUST remain untouched (CSS 直排不動)
  const originalVerticalCss = `/* 原书既有直排 CSS — 转换送 Kindle 时应完整保留不动 */
html {
  writing-mode: vertical-rl;
  -epub-writing-mode: vertical-rl;
  -webkit-writing-mode: vertical-rl;
}

body {
  margin: 0;
  padding: 0;
}

h1 {
  font-weight: bold;
  margin-left: 1.5em;
}

p {
  text-indent: 2em;
  margin: 0;
}
`;

  zip.file('OEBPS/styles/vertical.css', originalVerticalCss);

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:sample-vertical-cn-epub</dc:identifier>
    <dc:title>山居秋暝：简体直排测试本</dc:title>
    <dc:creator>苏明远</dc:creator>
    <dc:language>zh-CN</dc:language>
    <meta name="primary-writing-mode" content="vertical-rl"/>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles/vertical.css" media-type="text/css"/>
    <item id="ch1" href="text/ch01.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch02.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx" page-progression-direction="rtl">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`,
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:sample-vertical-cn-epub"/></head>
  <docTitle><text>山居秋暝：简体直排测试本</text></docTitle>
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>第一回 松林问茶</text></navLabel>
      <content src="text/ch01.xhtml"/>
    </navPoint>
    <navPoint id="np2" playOrder="2">
      <navLabel><text>第二回 墨屏观字</text></navLabel>
      <content src="text/ch02.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`,
  );

  zip.file(
    'OEBPS/text/ch01.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>第一回 松林问茶</title>
  <link rel="stylesheet" type="text/css" href="../styles/vertical.css"/>
</head>
<body>
  <h1>第一回 松林问茶</h1>
  <p>“山里的雾气刚散，先生要不要来一碗热腾腾的干面？”老板娘笑着问。</p>
  <p>范先生放下手里的笔记本电脑与软件资料，轻轻点头：“好啊，再泡一壶松针茶吧……”</p>
  <p>窗外阳光洒在青石板上，他突然发现头发上沾着一片红叶，忍不住笑出声来。</p>
</body>
</html>`,
  );

  zip.file(
    'OEBPS/text/ch02.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>第二回 墨屏观字</title>
  <link rel="stylesheet" type="text/css" href="../styles/vertical.css"/>
</head>
<body>
  <h1>第二回 墨屏观字</h1>
  <p>这本测试书原本已经带有 vertical-rl 的直排 CSS，但语言还是 zh-CN，而且 meta 写着 vertical-rl。</p>
  <p>通过 Kindle 直排配方转换后：spine 保留 rtl，meta 会改为 horizontal-rl，语言设为 zh-hant，原本的 vertical.css 则完全保持不动！</p>
</body>
</html>`,
  );

  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
  return new File([blob], '山居秋暝_简体直排测试本.epub', { type: 'application/epub+zip' });
}

export function createSampleTxtFile(): File {
  const blob = new Blob([SAMPLE_TXT_CONTENT], { type: 'text/plain;charset=utf-8' });
  return new File([blob], SAMPLE_TXT_FILENAME, { type: 'text/plain' });
}
