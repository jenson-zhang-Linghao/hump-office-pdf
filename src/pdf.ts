import { t } from './i18n';
import {
  AnnotationMode, getDocument, GlobalWorkerOptions, TextLayer,
  type PDFDocumentProxy, type PDFPageProxy, type PageViewport,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  degrees, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFName,
  PDFOptionList, PDFRadioGroup, PDFString, PDFTextField, PDFHexString, rgb,
  beginText, endText, popGraphicsState, pushGraphicsState, setFillingColor, setFontAndSize, setTextMatrix, showText,
  type PDFFont, type PDFPage, type PDFImage,
} from 'pdf-lib';
import { colorComponents, isAnnotation, offset, type Mark, type OriginalImage, type Page, type State, type Value } from './model';
import { loadAnnotations, saveAnnotationSequence, writeAnnotation } from './pdf-annotations';
import { applyImageEdits, embeddedImage, inspectOriginalImages } from './pdf-images';
import { applyReplacement, inspectOriginalText } from './replace';
import { pdfTextFonts } from './text-fonts';

GlobalWorkerOptions.workerSrc = workerUrl;
const base = import.meta.env.BASE_URL;
const resources = new URL(base + 'pdf-assets/', document.baseURI).href;

export function openPdf(data: Uint8Array) {
  return getDocument({
    data: data.slice(),
    cMapUrl: resources + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: resources + 'standard_fonts/',
    wasmUrl: resources + 'wasm/',
    iccUrl: resources + 'iccs/',
    enableXfa: false,
    isEvalSupported: false,
  }).promise;
}

export async function openEditablePdf(data: Uint8Array) {
  const document = await PDFDocument.load(data, { updateMetadata: false }).catch(() => undefined);
  const { marks, sequence } = document ? loadAnnotations(document) : { marks: [], sequence: 0 };
  const backing = document && marks.length ? await document.save({ updateFieldAppearances: false }) : data;
  return { data: backing, original: await openPdf(backing), marks, sequence };
}

export class Source {
  private nativeDocument?: Promise<PDFDocument>;
  private readonly originalImages = new Map<number, Promise<Omit<OriginalImage, 'page'>[]>>();
  private alternate?: { replacements: State['replacements']; images: OriginalImage[]; proxy: Promise<PDFDocumentProxy> };
  constructor(readonly data: Uint8Array, readonly original: PDFDocumentProxy, readonly title: string) {}

  async page(page: Page, state: Pick<State, 'replacements' | 'marks'>) {
    const { replacements } = state;
    const images = state.marks.filter(mark => mark.kind === 'original-image');
    if (!replacements.some(edit => edit.target.source === page.source) && !images.some(edit => edit.target.source === page.source)) {
      return this.original.getPage(page.source + 1);
    }
    if (!this.alternate || this.alternate.replacements !== replacements || this.alternate.images.length !== images.length ||
        images.some((image, index) => image !== this.alternate?.images[index])) {
      const previous = this.alternate;
      const proxy = (async () => {
        const pdf = await PDFDocument.load(this.data);
        const fontFor = pdfTextFonts(pdf);
        for (const edit of replacements) await applyReplacement(pdf, edit, fontFor);
        await applyImageEdits(pdf, images, new Map());
        return openPdf(await pdf.save({ updateFieldAppearances: false }));
      })();
      this.alternate = { replacements, images, proxy };
      void proxy.finally(() => previous?.proxy.then(old => old.destroy())).catch(() => {});
    }
    return (await this.alternate.proxy).getPage(page.source + 1);
  }

  async inspectText(source: number, text: string) {
    this.nativeDocument ??= PDFDocument.load(this.data);
    return inspectOriginalText(await this.nativeDocument, source, text);
  }

  images(source: number) {
    let inspection = this.originalImages.get(source);
    if (!inspection) {
      this.nativeDocument ??= PDFDocument.load(this.data);
      inspection = this.nativeDocument.then(pdf => inspectOriginalImages(pdf, source)).catch(() => []);
      this.originalImages.set(source, inspection);
    }
    return inspection;
  }

  dispose() {
    void this.original.destroy().catch(() => {});
    void this.alternate?.proxy.then(proxy => proxy.destroy()).catch(() => {});
  }
}

export function viewport(page: Page, source: PDFPageProxy, scale = 1) {
  return source.getViewport({ scale, rotation: (source.rotate + page.turn) % 360 });
}
export type View = ReturnType<typeof viewport>;

export function paintPage(canvas: HTMLCanvasElement, source: PDFPageProxy, view: PageViewport, ratio: number, annotations = AnnotationMode.ENABLE) {
  canvas.width = Math.max(1, Math.floor(view.width * ratio));
  canvas.height = Math.max(1, Math.floor(view.height * ratio));
  canvas.style.width = view.width + 'px';
  canvas.style.height = view.height + 'px';
  return source.render({ canvas, viewport: view, transform: [ratio, 0, 0, ratio, 0, 0], annotationMode: annotations });
}

export function textLayer(container: HTMLElement, source: PDFPageProxy, view: PageViewport) {
  container.style.setProperty('--scale-factor', String(view.scale));
  container.style.setProperty('--total-scale-factor', String(view.scale * view.userUnit));
  // Match the font fallback used by PDF.js for measuring the page text.
  container.lang = 'en';
  const textContentSource = source.streamTextContent().pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (chunk.lang) container.lang = chunk.lang;
      controller.enqueue(chunk);
    },
  }));
  const layer = new TextLayer({ container, viewport: view, textContentSource });
  return layer;
}

const glyphsByFont = new WeakMap<PDFFont, Set<number>>();
function glyphs(font: PDFFont) {
  let supported = glyphsByFont.get(font);
  if (!supported) {
    supported = new Set(font.getCharacterSet());
    glyphsByFont.set(font, supported);
  }
  return supported;
}

async function drawTextMark(page: PDFPage, mark: Extract<Mark, { kind: 'text' }>, fontFor: ReturnType<typeof pdfTextFonts>) {
  const font = await fontFor(mark.text, mark.font);
  const supported = glyphs(font);
  const options = { size: mark.size, lineHeight: mark.size * 1.35, rotate: degrees(mark.angle), color: rgb(...colorComponents(mark.color)) };
  const missing = [...mark.text].filter(character => character !== '\n' && !supported.has(character.codePointAt(0)!));
  if (!missing.length) {
    const [x, y] = offset(mark.x, mark.y, mark.angle, 0, mark.size * 0.82);
    page.drawText(mark.text, { ...options, x, y, font });
    return;
  }
  const fallback = await fontFor(missing.join(''), 'sans-sc');
  const fallbackGlyphs = glyphs(fallback);
  if (missing.some(character => !fallbackGlyphs.has(character.codePointAt(0)!))) {
    throw new Error(t('unsupportedGlyph'));
  }
  const keys = new Map([font, fallback].map(face => [face, page.node.newFontDictionary(face.name, face.ref)]));
  const angle = mark.angle * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const operators = [pushGraphicsState(), beginText(), setFillingColor(options.color)];
  for (const [lineIndex, line] of mark.text.split('\n').entries()) {
    const runs: { font: PDFFont; text: string }[] = [];
    for (const character of line) {
      const face = supported.has(character.codePointAt(0)!) ? font : fallback;
      const last = runs.at(-1);
      if (last?.font === face) last.text += character;
      else runs.push({ font: face, text: character });
    }
    let left = 0;
    for (const run of runs) {
      const [x, y] = offset(mark.x, mark.y, mark.angle, left, mark.size * 0.82 + lineIndex * options.lineHeight);
      operators.push(setTextMatrix(cos, sin, -sin, cos, x, y), setFontAndSize(keys.get(run.font)!, mark.size), showText(run.font.encodeText(run.text)));
      left += run.font.widthOfTextAtSize(run.text, mark.size);
    }
  }
  // Keep fallback runs in one text object so extractors can recover the line.
  page.pushOperators(...operators, endText(), popGraphicsState());
}

async function drawMark(pdf: PDFDocument, page: PDFPage, mark: Mark, fontFor: ReturnType<typeof pdfTextFonts>, images: Map<string, PDFImage>) {
  if (isAnnotation(mark)) {
    writeAnnotation(pdf, page, mark);
  } else if (mark.kind === 'text') {
    await drawTextMark(page, mark, fontFor);
  } else if (mark.kind === 'rect') {
    const [x, y] = offset(mark.x, mark.y, mark.angle, 0, mark.height);
    page.drawRectangle({
      x, y, width: mark.width, height: mark.height, rotate: degrees(mark.angle),
      borderColor: rgb(...colorComponents(mark.color)), borderWidth: 1.5,
    });
  } else if (mark.kind === 'image') {
    const image = await embeddedImage(pdf, images, mark.data);
    const [x, y] = offset(mark.x, mark.y, mark.angle, 0, mark.height);
    page.drawImage(image, { x, y, width: mark.width, height: mark.height, rotate: degrees(mark.angle) });
  }
}

function limitAutomaticFont(entity: { getDefaultAppearance(): string | undefined; setDefaultAppearance(appearance: string): void }, useDefault: boolean, cap: boolean) {
  const appearance = entity.getDefaultAppearance();
  if (!appearance && useDefault) entity.setDefaultAppearance('/Helvetica 12 Tf 0 g');
  else if (appearance) {
    const updated = appearance.replace(/(\/[^\s]+\s+)([\d.]+)(\s+Tf\b)/g,
      (match, prefix: string, size: string, suffix: string) =>
        Number(size) === 0 || cap && Number(size) > 18 ? prefix + '12' + suffix : match);
    if (updated !== appearance) entity.setDefaultAppearance(updated);
  }
}

async function fillForm(pdf: PDFDocument, values: Record<string, Value>, fontFor: (text: string) => Promise<PDFFont>) {
  if (!Object.keys(values).length) return;
  const form = pdf.getForm();
  const fields = new Map(form.getFields().map(field => [field.getName(), field]));
  const resourcesKey = PDFName.of('DR');
  const fontKey = PDFName.of('Font');
  function registerFont(font: PDFFont) {
    const resources = form.acroForm.dict.lookupMaybe(resourcesKey, PDFDict) ?? pdf.context.obj({});
    const fonts = resources.lookupMaybe(fontKey, PDFDict) ?? pdf.context.obj({});
    const key = PDFName.of(font.name);
    if (!fonts.has(key)) fonts.set(key, font.ref);
    resources.set(fontKey, fonts);
    form.acroForm.dict.set(resourcesKey, resources);
  }
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    if (field instanceof PDFTextField && typeof value === 'string') {
      const cap = field.isMultiline() || !field.getText();
      field.setText(value);
      limitAutomaticFont(field.acroField, true, cap);
      field.acroField.getWidgets().forEach(widget => limitAutomaticFont(widget, false, cap));
      const font = await fontFor(value);
      registerFont(font);
      field.updateAppearances(font);
    } else if (field instanceof PDFCheckBox) {
      if (value) field.check();
      else field.uncheck();
      field.defaultUpdateAppearances();
    } else if (field instanceof PDFRadioGroup && typeof value === 'string') {
      const index = field.acroField.getOnValues().findIndex(option => option.decodeText() === value);
      const option = field.getOptions()[index];
      if (option !== undefined) field.select(option);
      field.defaultUpdateAppearances();
    } else if ((field instanceof PDFDropdown || field instanceof PDFOptionList) && (typeof value === 'string' || Array.isArray(value))) {
      const options = field.acroField.getOptions();
      const all = Array.isArray(value) ? value : value ? [value] : [];
      const indices = options.flatMap((option, index) => all.includes(option.value.decodeText()) ? [index] : []);
      if (indices.length !== all.length) throw new Error(t('formOptionsChanged'));
      const displayed = indices.map(index => options[index].display.decodeText());
      if (!displayed.length) field.clear();
      else field.select(displayed);
      const font = await fontFor(field.getOptions().join(''));
      registerFont(font);
      field.updateAppearances(font);
      // Keep export values and selection indices even when their display labels differ.
      const selected = indices.map(index => options[index].value);
      if (selected.length) field.acroField.dict.set(PDFName.of('V'), selected.length === 1 ? selected[0] : pdf.context.obj(selected));
      if (selected.length && field.isMultiselect()) field.acroField.dict.set(PDFName.of('I'), pdf.context.obj(indices));
    }
  }
}

export async function exportPdf(source: Source, state: State, annotationSequence: number) {
  const pdf = await PDFDocument.load(source.data);
  const fontFor = pdfTextFonts(pdf);
  for (const edit of state.replacements) await applyReplacement(pdf, edit, fontFor);
  const images = new Map<string, PDFImage>();
  await applyImageEdits(pdf, state.marks.filter(mark => mark.kind === 'original-image'), images);
  await fillForm(pdf, state.values, fontFor);
  const origin = pdf.getPages();
  const surviving = new Set(state.pages.map(page => page.source));
  if (pdf.catalog.has(PDFName.of('AcroForm')) && origin.some((_, index) => !surviving.has(index))) {
    const form = pdf.getForm();
    const removed = new Set(origin.filter((_, index) => !surviving.has(index)).map(page => page.ref));
    for (const field of form.getFields()) {
      const widgets = field.acroField.getWidgets();
      for (let i = widgets.length - 1; i >= 0; i--) {
        const widget = widgets[i];
        const widgetPage = widget.P() ?? pdf.context.getObjectRef(widget.dict);
        const page = widget.P() ? widgetPage : widgetPage && pdf.findPageForAnnotationRef(widgetPage)?.ref;
        if (!page || !removed.has(page)) continue;
        if (field.acroField.getWidgets().length <= 1) {
          form.removeField(field);
          break;
        }
        field.acroField.removeWidget(i);
        if (field instanceof PDFRadioGroup) field.acroField.removeExportValue(i);
      }
    }
  }
  // Move existing page references in their original document to preserve links and form dictionaries.
  const order = origin.map((_, index) => index);
  for (const [index, page] of state.pages.entries()) {
    const result = origin[page.source];
    const from = order.indexOf(page.source);
    if (from !== index) {
      for (const key of [PDFName.Resources, PDFName.MediaBox, PDFName.CropBox, PDFName.Rotate]) {
        const value = result.node.getInheritableAttribute(key);
        if (value) result.node.set(key, value);
      }
      pdf.removePage(from);
      pdf.insertPage(index, result);
      order.splice(index, 0, ...order.splice(from, 1));
    }
    result.setRotation(degrees((result.getRotation().angle + page.turn) % 360));
    for (const mark of state.marks.filter(mark => mark.page === page.id)) await drawMark(pdf, result, mark, fontFor, images);
  }
  while (pdf.getPageCount() > state.pages.length) pdf.removePage(pdf.getPageCount() - 1);
  saveAnnotationSequence(pdf, annotationSequence);
  return pdf.save({ updateFieldAppearances: false });
}
