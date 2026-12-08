import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFPage } from 'pdf-lib';
import { colorComponents, offset, type Annotation, type HighlightQuad, type Point } from './model';
import { t } from './i18n';

const prefix = 'HumpPDF-';
const name = PDFName.of;
const annotationSequenceKey = name('HumpAnnotationSequence');
const iconRadius = 9;
type Box = [number, number, number, number];

function bounds(points: Point[], padding = 0): Box {
  const [first, ...rest] = points;
  return rest.reduce<Box>(([left, bottom, right, top], [x, y]) =>
    [Math.min(left, x - padding), Math.min(bottom, y - padding), Math.max(right, x + padding), Math.max(top, y + padding)],
  [first[0] - padding, first[1] - padding, first[0] + padding, first[1] + padding]);
}

function path(points: Point[], [left, bottom]: Box) {
  return points.map(([x, y], i) => `${x - left} ${y - bottom} ${i === 0 ? 'm' : 'l'}`).join('\n');
}

export function writeAnnotation(pdf: PDFDocument, page: PDFPage, mark: Annotation) {
  const { x, y, angle } = mark;
  const color = colorComponents(mark.color);
  const paint = color.join(' ');
  let rect: Box;
  let appearance: string;
  const properties: Record<string, string | number | number[] | number[][] | PDFHexString | { Type: string; W: number; S: string }> = {};
  let resources = pdf.context.obj({});
  if (mark.kind === 'highlight') {
    const quads: HighlightQuad[] = 'quads' in mark ? mark.quads : [[
      [x, y], offset(x, y, angle, mark.width, 0),
      offset(x, y, angle, 0, mark.height), offset(x, y, angle, mark.width, mark.height),
    ]];
    rect = bounds(quads.flat());
    properties.Subtype = 'Highlight';
    properties.QuadPoints = quads.flat(2);
    if ('quote' in mark) properties.HumpTextQuote = PDFHexString.fromText(mark.quote);
    properties.CA = 0.36;
    resources = pdf.context.obj({ ExtGState: { Highlight: { Type: 'ExtGState', ca: 0.36, BM: 'Multiply' } } });
    const polygons = quads.map(([first, second, third, fourth]) => path([first, second, fourth, third], rect) + '\nh');
    appearance = ['/Highlight gs', paint + ' rg', ...polygons, 'f'].join('\n');
  } else if (mark.kind === 'ink') {
    if (mark.points.length < 2) return;
    const points = mark.points.map(point => offset(x, y, angle, ...point));
    rect = bounds(points, 1);
    properties.Subtype = 'Ink';
    properties.InkList = [points.flat()];
    properties.BS = { Type: 'Border', W: 2, S: 'S' };
    appearance = `${paint} RG\n2 w 1 J 1 j\n${path(points, rect)}\nS`;
  } else {
    rect = [x - iconRadius, y - iconRadius, x + iconRadius, y + iconRadius];
    properties.Subtype = 'Text';
    properties.Name = 'Comment';
    appearance = `${paint} rg\n2 2 14 14 re f\n1 g\n4 11 10 1 re f\n4 8 10 1 re f\n4 5 6 1 re f`;
  }
  const form = pdf.context.flateStream(appearance, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]], Resources: resources,
  });
  const annotation = pdf.context.obj({
    Type: 'Annot', Rect: rect, P: page.ref, F: mark.kind === 'note' ? 20 : 4, C: color,
    NM: PDFString.of(prefix + mark.id), Contents: PDFHexString.fromText(mark.comment),
    AP: { N: pdf.context.register(form) }, ...properties,
  });
  if (mark.number) {
    annotation.set(name('HumpAnnotationNumber'), PDFNumber.of(mark.number));
    annotation.set(name('Subj'), PDFHexString.fromText(t('annotationNumber', { number: `#${mark.number}` })));
  }
  page.node.addAnnot(pdf.context.register(annotation));
}

function numbers(array?: PDFArray) {
  if (!array) return [];
  return array.asArray().map((_, i) => {
    const value = array.lookup(i);
    return value instanceof PDFNumber ? value.asNumber() : NaN;
  });
}

function readText(value: unknown) {
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '';
}

function readNumber(value: unknown) {
  const number = value instanceof PDFNumber ? value.asNumber() : 0;
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

export function saveAnnotationSequence(pdf: PDFDocument, sequence: number) {
  if (sequence > 0) pdf.catalog.set(annotationSequenceKey, PDFNumber.of(sequence));
}

function readAnnotation(dict: PDFDict, page: string): Annotation | undefined {
  const identifier = readText(dict.lookup(name('NM')));
  if (!identifier.startsWith(prefix) || identifier.length === prefix.length) return;
  const rgb = numbers(dict.lookupMaybe(name('C'), PDFArray));
  if (rgb.length !== 3 || rgb.some(channel => !Number.isFinite(channel) || channel < 0 || channel > 1)) return;
  const record = {
    id: identifier.slice(prefix.length), page, angle: 0,
    number: readNumber(dict.lookup(name('HumpAnnotationNumber'))) || undefined,
    comment: readText(dict.lookup(name('Contents'))),
    color: '#' + rgb.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join(''),
  };
  const subtype = dict.lookupMaybe(name('Subtype'), PDFName)?.decodeText();
  if (subtype === 'Text') {
    const rect = numbers(dict.lookupMaybe(name('Rect'), PDFArray));
    if (rect.length !== 4 || rect.some(value => !Number.isFinite(value))) return;
    return { ...record, kind: 'note', x: (rect[0] + rect[2]) / 2, y: (rect[1] + rect[3]) / 2 };
  }
  if (subtype === 'Highlight') {
    const points = numbers(dict.lookupMaybe(name('QuadPoints'), PDFArray));
    if (!points.length || points.length % 8 || points.some(value => !Number.isFinite(value))) return;
    const [x, y, rightX, rightY, bottomX, bottomY] = points;
    const quote = readText(dict.lookup(name('HumpTextQuote')));
    if (quote) {
      const quads: HighlightQuad[] = [];
      for (let i = 0; i < points.length; i += 8) {
        const [ax, ay, bx, by, cx, cy, dx, dy] = points.slice(i, i + 8);
        quads.push([[ax, ay], [bx, by], [cx, cy], [dx, dy]]);
      }
      return { ...record, kind: 'highlight', x, y, quads, quote };
    }
    if (points.length !== 8) return;
    const width = Math.hypot(rightX - x, rightY - y);
    const height = Math.hypot(bottomX - x, bottomY - y);
    if (!width || !height) return;
    return { ...record, kind: 'highlight', x, y, width, height, angle: Math.atan2(rightY - y, rightX - x) * 180 / Math.PI };
  }
  if (subtype === 'Ink') {
    const paths = dict.lookupMaybe(name('InkList'), PDFArray);
    if (paths?.size() !== 1) return;
    const coordinates = numbers(paths.lookupMaybe(0, PDFArray));
    if (coordinates.length < 4 || coordinates.length % 2 || coordinates.some(value => !Number.isFinite(value))) return;
    const [x, y] = coordinates;
    const points: Point[] = [];
    for (let i = 0; i < coordinates.length; i += 2) points.push([coordinates[i] - x, y - coordinates[i + 1]]);
    return { ...record, kind: 'ink', x, y, points };
  }
}

/** Detach editor annotations from the backing PDF so only the editable overlays paint them. */
export function loadAnnotations(pdf: PDFDocument) {
  const marks: Annotation[] = [];
  const ids = new Set<string>();
  for (const [index, page] of pdf.getPages().entries()) {
    const annotations = page.node.Annots();
    if (!annotations) continue;
    const removed = new Map<PDFRef, Annotation>();
    for (const ref of annotations.asArray()) {
      if (!(ref instanceof PDFRef)) continue;
      const dict = pdf.context.lookup(ref);
      if (!(dict instanceof PDFDict)) continue;
      let mark: Annotation | undefined;
      try {
        mark = readAnnotation(dict, 'page-' + index);
      } catch {
        continue;
      }
      if (!mark || removed.has(ref)) continue;
      if (ids.has(mark.id)) mark.id = crypto.randomUUID();
      ids.add(mark.id);
      removed.set(ref, mark);
      marks.push(mark);
    }
    if (!removed.size) continue;
    for (let i = annotations.size() - 1; i >= 0; i--) {
      const ref = annotations.get(i);
      if (!(ref instanceof PDFRef)) continue;
      const dict = pdf.context.lookup(ref);
      const parent = dict instanceof PDFDict && dict.get(name('Subtype')) === name('Popup') ? dict.get(name('Parent')) : undefined;
      const related = parent instanceof PDFRef && removed.has(parent);
      if (!removed.has(ref) && !related) continue;
      annotations.remove(i);
      pdf.context.delete(ref);
    }
  }
  let sequence = readNumber(pdf.catalog.lookup(annotationSequenceKey));
  const assigned = new Set<number>();
  for (const mark of marks) {
    if (!mark.number || assigned.has(mark.number)) {
      mark.number = undefined;
      continue;
    }
    assigned.add(mark.number);
    sequence = Math.max(sequence, mark.number);
  }
  for (const mark of marks) mark.number ??= ++sequence;
  return { marks, sequence };
}
