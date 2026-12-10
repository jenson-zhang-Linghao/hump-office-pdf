# OwlOffice PDF · 在线 PDF 编辑器 / Online PDF Editor

[简体中文](#简体中文) · [English](#english)

[在线使用中文版](https://jenson-zhang-linghao.github.io/OwlOffice-pdf/) · [Open the English editor](https://jenson-zhang-linghao.github.io/OwlOffice-pdf/en/)

## 简体中文

OwlOffice PDF 是一个支持简体中文和英文的在线 PDF 编辑器。可以直接在浏览器里修改 PDF 文字、替换图片、添加批注、调整页面顺序和填写表单。文件在当前浏览器处理，生成的 PDF 可下载到本机。

### 功能

- **修改 PDF 文字和图片**。点击「修改」后直接选中页面对象。右侧可以调整原文内容、字体、字号和颜色，也可用 PNG 或 JPEG 替换图片并调整位置、尺寸和角度。点击「退出修改」或按 Esc 返回阅读状态。
- **PDF 批注**。拖选文字后添加批注，或使用区域高亮、手绘和便签。批注显示编号，可按「上一条」「下一条」跨页查看。
- **整理、填写与签名**。拖动缩略图重排页面，旋转或删除页面，填写现有 AcroForm 字段，绘制手写签名。支持搜索、缩放、撤销和重做。
- **双语界面**。顶部「English／中文」直接切换界面语言，并保留当前文档和编辑状态。

可编辑的原文需要有可解码、能唯一定位的文本段。图片修改支持直接绘制在 PDF 页面上的图片。手写签名以图像保存。扫描件可阅读和批注。

### 本地运行

```sh
npm ci
npm run dev
```

中文版位于 `/`，英文版位于 `/en/`。首次进入会打开一份三页示例，第三页包含可填写表单。

### 生产构建和搜索收录

```sh
SITE_URL=https://your-domain.example/ npm run build
```

将示例地址替换为公开部署地址，并将 `dist/` 部署到静态站点，保留 `/en/` 指向英文版的静态 HTML。中英文页面各自包含标题、搜索摘要、产品说明和互相链接。配置 `SITE_URL` 后，构建也会生成正式的 canonical、`hreflang`、`sitemap.xml` 和带站点地图地址的 `robots.txt`。

上线后可在 Google Search Console 或 Bing Webmaster Tools 提交站点地图。若部署在子路径，请让站点根目录的 `robots.txt` 指向生成的站点地图。

## English

OwlOffice PDF is a bilingual online PDF editor with a Simplified Chinese and English interface. Edit PDF text, replace images, annotate documents, rearrange pages, and fill forms directly in your browser. Files are processed locally, and the edited PDF is available to download.

### Features

- **Edit PDF text and images.** Select **Edit**, then click existing text or an image. Change text, font, size, and color, or replace an image with a PNG or JPEG and adjust its position, size, or rotation. Select **Exit edit mode** or press Esc to go back to reading.
- **Annotate PDFs.** Select text to add a comment, or use area highlights, freehand drawing, and sticky notes. Numbered comments can be browsed across pages.
- **Organize, fill, and sign.** Reorder pages with thumbnails, rotate or remove pages, fill existing AcroForm fields, and draw a signature. Search, zoom, undo, and redo are available.
- **Switch languages.** Use **English／中文** in the header to change the interface while keeping the open document and its edits.

Original text editing requires a decodable text run that can be identified uniquely. Image editing supports images drawn directly on a PDF page. Handwritten signatures are saved as images. Scanned PDFs can be viewed and annotated.

### Run locally

```sh
npm ci
npm run dev
```

The Chinese interface is at `/` and the English interface is at `/en/`. The app opens with a three-page sample with fillable fields on page three.

### Build and help search engines discover the app

```sh
SITE_URL=https://your-domain.example/ npm run build
```

Replace the example URL with the public deployment address, then publish `dist/` on a static host, serving the English HTML at `/en/`. Each language has its own page title, description, product copy, and language link. With `SITE_URL` set, the build also adds canonical and `hreflang` links and generates `sitemap.xml` plus a `robots.txt` sitemap reference.

After deployment, the sitemap can be submitted to Google Search Console or Bing Webmaster Tools. For a subpath deployment, point the origin's `robots.txt` at the generated sitemap.

### Implementation and fonts

PDF.js renders documents, pdf-lib writes edits into PDFs, and fontkit embeds fonts. `public/NotoSansSC.ttf` and `public/NotoSerifSC.ttf` are regular-weight static instances. Other fonts and their licenses are in `public/fonts/`, including `public/fonts/preview/` with the small font menu subsets.
