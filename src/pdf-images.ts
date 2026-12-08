import { t } from './i18n';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFDocument, type PDFImage, type PDFPage } from 'pdf-lib';
import { offset, type OriginalImage } from './model';

type Matrix = [number, number, number, number, number, number];
type ImageDraw = { image: Omit<OriginalImage, 'page'>; matrix: Matrix; from: number; to: number };
const identity: Matrix = [1, 0, 0, 1, 0, 0];
const name = PDFName.of;

function multiply([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function inverse([a, b, c, d, e, f]: Matrix): Matrix {
  const determinant = a * d - b * c;
  return [d, -b, -c, a, c * f - d * e, b * e - a * f].map(value => value / determinant) as Matrix;
}

function contentRefs(page: PDFPage) {
  const contents = page.node.get(PDFName.Contents);
  const resolved = page.doc.context.lookup(contents);
  return resolved instanceof PDFArray ? resolved.asArray() : contents ? [contents] : [];
}

function scanImages(pdf: PDFDocument, source: number) {
  const page = pdf.getPage(source);
  const refs = contentRefs(page);
  const xObjects = page.node.Resources()?.lookupMaybe(PDFName.XObject, PDFDict);
  const streams: string[] = [];
  const draws: ImageDraw[] = [];
  if (!xObjects) return { refs, streams, draws };
  let matrix = identity;
  const stack: Matrix[] = [];
  for (const [streamIndex, ref] of refs.entries()) {
    const stream = pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) return { refs, streams: [], draws: [] };
    const content = Array.from(decodePDFRawStream(stream).decode(), byte => String.fromCharCode(byte)).join('');
    const tokens = [...content.matchAll(/%[^\r\n]*|\((?:\\[\s\S]|[^()\\])*\)|<[\da-f\s]*>|<<|>>|\[|\]|\/[^\s()[\]<>/%]+|[^\s()[\]<>/%]+|[^\s]/gi)]
      .filter(token => !token[0].startsWith('%'));
    streams.push(content);
    // The bytes of inline images are not PDF operators. Skip streams with ambiguous token boundaries.
    if (tokens.some(token => ['BI', '(', ')'].includes(token[0]))) return { refs, streams: [], draws: [] };
    let draw = 0;
    let depth = 0;
    for (const [index, token] of tokens.entries()) {
      const operator = token[0];
      if (operator === '[' || operator === '<<') depth++;
      if (operator === ']' || operator === '>>') depth--;
      if (depth) continue;
      if (operator === 'q') stack.push(matrix);
      else if (operator === 'Q') matrix = stack.pop() ?? identity;
      else if (operator === 'cm' && index >= 6) {
        const values = tokens.slice(index - 6, index).map(value => Number(value[0]));
        if (values.every(Number.isFinite)) matrix = multiply(matrix, values as Matrix);
      } else if (operator === 'Do') {
        const ordinal = draw++;
        const operand = tokens[index - 1];
        if (!operand?.[0].startsWith('/')) continue;
        const resource = xObjects.lookup(name(operand[0].slice(1)));
        if (!(resource instanceof PDFRawStream) || resource.dict.lookup(name('Subtype')) !== name('Image')) continue;
        if (resource.dict.lookup(name('ImageMask'))?.toString() === 'true') continue;
        const [a, b, c, d, e, f] = matrix;
        const width = Math.hypot(a, b);
        const height = Math.hypot(c, d);
        if (!Number.isFinite(width + height + e + f) || width < 0.001 || height < 0.001 ||
            a * d - b * c <= 0 || Math.abs(a * c + b * d) > width * height * 0.001) continue;
        const target = { source, stream: streamIndex, draw: ordinal, name: operand[0] };
        draws.push({
          image: {
            kind: 'original-image', id: `original-image-${source}-${streamIndex}-${ordinal}`, target,
            x: c + e, y: d + f, width, height, angle: Math.atan2(b, a) * 180 / Math.PI, color: '#000000',
          },
          matrix, from: operand.index, to: token.index + operator.length,
        });
      }
    }
  }
  return { refs, streams, draws };
}

export function inspectOriginalImages(pdf: PDFDocument, source: number) {
  try {
    return scanImages(pdf, source).draws.map(draw => draw.image);
  } catch {
    return [];
  }
}

export async function embeddedImage(pdf: PDFDocument, cache: Map<string, PDFImage>, data: string) {
  const saved = cache.get(data);
  if (saved) return saved;
  const image = await (data.startsWith('data:image/png') ? pdf.embedPng(data) : pdf.embedJpg(data));
  cache.set(data, image);
  return image;
}

export async function applyImageEdits(pdf: PDFDocument, edits: OriginalImage[], cache: Map<string, PDFImage>) {
  for (const source of new Set(edits.map(edit => edit.target.source))) {
    const { refs, streams, draws } = scanImages(pdf, source);
    const page = pdf.getPage(source);
    const patches = new Map<number, { from: number; to: number; text: string }[]>();
    const resources = page.node.Resources()?.clone(pdf.context) ?? pdf.context.obj({});
    const xObjects = resources.lookupMaybe(PDFName.XObject, PDFDict)?.clone(pdf.context) ?? pdf.context.obj({});
    resources.set(PDFName.XObject, xObjects);
    page.node.set(PDFName.Resources, resources);
    for (const edit of edits.filter(edit => edit.target.source === source)) {
      const match = draws.find(item => item.image.id === edit.id && item.image.target.name === edit.target.name);
      if (!match) throw new Error(t('imageLocationError'));
      const { image, matrix, from, to } = match;
      let text = '';
      if (!edit.deleted) {
        let resource = image.target.name;
        if (edit.data) {
          const replacement = await embeddedImage(pdf, cache, edit.data);
          const key = xObjects.uniqueKey('HumpImage');
          xObjects.set(key, replacement.ref);
          resource = key.toString();
        }
        text = resource + ' Do';
        if (edit.x !== image.x || edit.y !== image.y || edit.width !== image.width || edit.height !== image.height || edit.angle !== image.angle) {
          const [x, y] = offset(edit.x, edit.y, edit.angle, 0, edit.height);
          const radians = edit.angle * Math.PI / 180;
          const cos = Math.cos(radians);
          const sin = Math.sin(radians);
          const desired: Matrix = [edit.width * cos, edit.width * sin, -edit.height * sin, edit.height * cos, x, y];
          const transform = multiply(inverse(matrix), desired).map(value => PDFNumber.of(value).toString()).join(' ');
          text = `q\n${transform} cm\n${text}\nQ`;
        }
      }
      const streamIndex = edit.target.stream;
      const changes = patches.get(streamIndex) ?? [];
      changes.push({ from, to, text });
      patches.set(streamIndex, changes);
    }
    for (const [streamIndex, changes] of patches) {
      let content = streams[streamIndex];
      for (const { from, to, text } of changes.sort((a, b) => b.from - a.from)) {
        content = content.slice(0, from) + '\n' + text + '\n' + content.slice(to);
      }
      refs[streamIndex] = pdf.context.register(pdf.context.flateStream(Uint8Array.from(content, char => char.charCodeAt(0))));
    }
    page.node.set(PDFName.Contents, pdf.context.obj(refs));
  }
}
