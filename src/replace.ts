import { t } from './i18n';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFFont, type PDFPage } from 'pdf-lib';
import { colorComponents, type OriginalText, type Replacement } from './model';
import type { TextFont } from './text-fonts';

const name = PDFName.of;
const locationError = () => new Error(t('originalLocationError'));
const standard = /^(?:Helvetica|Times|Courier)(?:-(?:Roman|Bold|Oblique|Italic|BoldOblique|BoldItalic))?$/;

type Paint = { hex: string; operator: string };
type TextEncoding = { unit: 1 | 2; glyphs: ReadonlyMap<number, string> };
type TextState = {
  fontKey?: string;
  fontName?: string;
  encoding?: TextEncoding;
  size: number;
  paint?: Paint;
  render: number;
};
type TextOperation = {
  target: Omit<OriginalText, 'characters'>;
  fontKey: string;
  paint?: Paint;
  operands: { from: number; to: number; text: string }[];
  rawText: string;
  array: boolean;
  showStart: number;
  showEnd: number;
  content: string;
  encoding: TextEncoding;
};

function readString(token: string): string | undefined {
  if (token.startsWith('<')) {
    const hex = token.slice(1, -1).replace(/\s/g, '');
    if (hex.length % 2) return;
    return hex.replace(/../g, digits => String.fromCharCode(parseInt(digits, 16)));
  }
  const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
  return token.slice(1, -1).replace(/\\([0-7]{1,3}|\r\n|[\s\S])|\r\n?/g, (_, escaped: string | undefined) => {
    if (escaped === undefined) return '\n';
    if (escaped === '\r' || escaped === '\n' || escaped === '\r\n') return '';
    if (/^[0-7]/.test(escaped)) return String.fromCharCode(parseInt(escaped, 8) & 255);
    return escapes[escaped] ?? escaped;
  });
}

const cmapCache = new WeakMap<PDFDict, ReadonlyMap<number, string> | null>();
function unicodeMap(font: PDFDict) {
  const cached = cmapCache.get(font);
  if (cached !== undefined) return cached ?? undefined;
  const stream = font.lookup(name('ToUnicode'));
  if (!(stream instanceof PDFRawStream)) {
    cmapCache.set(font, null);
    return;
  }
  const cmap = new TextDecoder().decode(decodePDFRawStream(stream).decode()).replace(/%[^\r\n]*/g, '');
  const values = new Map<number, string>();
  const code = (hex: string) => hex.match(/.{4}/g)?.map(part => String.fromCharCode(parseInt(part, 16))).join('') ?? '';
  for (const [, entries] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, source, target] of entries.matchAll(/<([\da-f]{4})>\s*<([\da-f]+)>/gi)) {
      if (target.length % 4 === 0) values.set(parseInt(source, 16), code(target));
    }
  }
  for (const [, entries] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, start, end, target, array] of entries.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>\s*(?:<([\da-f]+)>|\[([^\]]*)\])/gi)) {
      const first = parseInt(start, 16);
      const last = parseInt(end, 16);
      if (target && target.length % 4 === 0) {
        const base = BigInt('0x' + target);
        for (let cid = first; cid <= last; cid++) {
          const hex = (base + BigInt(cid - first)).toString(16).padStart(target.length, '0');
          if (hex.length === target.length) values.set(cid, code(hex));
        }
      } else if (array) {
        let cid = first;
        for (const [, hex] of array.matchAll(/<([\da-f]+)>/gi)) {
          if (cid > last) break;
          if (hex.length % 4 === 0) values.set(cid, code(hex));
          cid++;
        }
      }
    }
  }
  cmapCache.set(font, values.size ? values : null);
  return values.size ? values : undefined;
}

const ascii = new Map(Array.from({ length: 95 }, (_, index) => [index + 32, String.fromCharCode(index + 32)]));
const embeddedLatinCache = new WeakMap<PDFDict, TextEncoding | undefined>();
function fontEncoding(font: PDFDict, base: string): TextEncoding | undefined {
  const encoding = font.lookup(name('Encoding'));
  if (encoding === name('Identity-H')) {
    const glyphs = unicodeMap(font);
    return glyphs && { unit: 2, glyphs };
  }
  if (font.has(name('ToUnicode'))) return;
  if (standard.test(base) && (!encoding || encoding === name('WinAnsiEncoding'))) return { unit: 1, glyphs: ascii };
  if (encoding !== name('WinAnsiEncoding') || font.lookup(name('Subtype')) !== name('TrueType')) return;
  if (embeddedLatinCache.has(font)) return embeddedLatinCache.get(font);
  const descriptor = font.lookupMaybe(name('FontDescriptor'), PDFDict);
  const widths = font.lookupMaybe(name('Widths'), PDFArray);
  const first = font.lookupMaybe(name('FirstChar'), PDFNumber)?.asNumber();
  if (!descriptor?.has(name('FontFile2')) || !widths || first === undefined || !Number.isInteger(first)) return;
  const glyphs = new Map<number, string>();
  for (const [code, character] of ascii) {
    const index = code - first;
    if (index < 0 || index >= widths.size()) continue;
    const width = widths.lookupMaybe(index, PDFNumber);
    if (width && width.asNumber() > 0) glyphs.set(code, character);
  }
  const result = glyphs.size ? { unit: 1 as const, glyphs } : undefined;
  embeddedLatinCache.set(font, result);
  return result;
}

function decodeText(bytes: string, { unit, glyphs }: TextEncoding) {
  if (bytes.length % unit) return;
  let text = '';
  for (let i = 0; i < bytes.length; i += unit) {
    const code = unit === 2 ? (bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1) : bytes.charCodeAt(i);
    const glyph = glyphs.get(code);
    if (!glyph || [...glyph].length !== 1) return;
    text += glyph;
  }
  return text;
}

export function normalizedOriginalText(text: string) {
  return text.trim().replace(/\s+/gu, ' ');
}

function showOperands(tokens: RegExpMatchArray[], index: number, array: boolean, encoding: TextEncoding) {
  const last = index - 1;
  let first = last;
  if (array) {
    if (tokens[last]?.[0] !== ']') return;
    first--;
    while (first >= 0 && tokens[first][0] !== '[') {
      if (tokens[first][0] === ']') return;
      first--;
    }
    if (first < 0) return;
  }
  const operands: TextOperation['operands'] = [];
  const members = array ? tokens.slice(first + 1, last) : [tokens[first]];
  for (const token of members) {
    if (!token || token.index === undefined) return;
    if (array && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token[0])) continue;
    if (!/^\([\s\S]*\)$|^<[\da-f\s]*>$/i.test(token[0])) return;
    const bytes = readString(token[0]);
    const text = bytes === undefined ? undefined : decodeText(bytes, encoding);
    if (text === undefined) return;
    operands.push({ from: token.index, to: token.index + token[0].length, text });
  }
  const rawText = operands.map(operand => operand.text).join('');
  if (!rawText.trim()) return;
  return { rawText, operands, showStart: tokens[first].index!, array };
}

function pageStreams(page: PDFPage) {
  const contents = page.node.get(name('Contents'));
  const resolved = page.doc.context.lookup(contents);
  return resolved instanceof PDFArray ? resolved.asArray() : contents ? [contents] : [];
}

function textOperations(pdf: PDFDocument, source: number) {
  const page = pdf.getPage(source);
  const fonts = page.node.Resources()?.lookupMaybe(name('Font'), PDFDict);
  const operations: TextOperation[] = [];
  const stack: TextState[] = [];
  let state: TextState = { size: 0, paint: { hex: '#000000', operator: '0 g' }, render: 0 };
  let block: { shows: number; candidate?: TextOperation } | undefined;
  for (const [streamIndex, ref] of pageStreams(page).entries()) {
    const stream = pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) throw locationError();
    const content = Array.from(decodePDFRawStream(stream).decode(), byte => String.fromCharCode(byte)).join('');
    const tokens = [...content.matchAll(/%[^\r\n]*|\((?:\\[\s\S]|[^()\\])*\)|<[\da-fA-F\s]*>|<<|>>|\[|\]|\/[^\s()[\]<>/%]+|[^\s()[\]<>/%]+|[^\s]/g)]
      .filter(match => !match[0].startsWith('%'));
    if (tokens.some(match => match[0] === 'BI' || match[0] === '(' || match[0] === ')')) throw locationError();
    let show = 0;
    for (const [i, token] of tokens.entries()) {
      const previous = (count: number) => tokens[i - count];
      const op = token[0];
      switch (op) {
        case 'q':
          stack.push({ ...state });
          break;
        case 'Q':
          state = stack.pop() ?? { size: 0, render: 0 };
          break;
        case 'BT':
          block = { shows: 0 };
          break;
        case 'ET':
          if (block?.shows === 1 && block.candidate) block.candidate.target.canFormat = true;
          block = undefined;
          break;
        case 'g':
        case 'rg': {
          const count = op === 'g' ? 1 : 3;
          const components = Array.from({ length: count }, (_, offset) => previous(count - offset)?.[0]);
          const values = components.map(component => Number(component));
          const valid = values.every(value => Number.isFinite(value) && value >= 0 && value <= 1);
          const rgb = op === 'g' ? [values[0], values[0], values[0]] : values;
          const hex = '#' + rgb.map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('');
          state.paint = valid ? { hex, operator: components.join(' ') + ' ' + op } : undefined;
          break;
        }
        case 'k':
        case 'cs':
        case 'sc':
        case 'scn':
          state.paint = undefined;
          break;
        case 'Tr':
          state.render = Number(previous(1)?.[0]);
          break;
        case 'Tf': {
          const key = previous(2)?.[0];
          const font = key?.startsWith('/') ? fonts?.lookupMaybe(name(key.slice(1)), PDFDict) : undefined;
          const base = font?.lookupMaybe(name('BaseFont'), PDFName)?.decodeText();
          state.fontKey = key;
          state.size = Number(previous(1)?.[0]);
          state.fontName = base;
          state.encoding = font && base ? fontEncoding(font, base) : undefined;
          break;
        }
        case "'":
        case '"':
        case 'TJ':
        case 'Tj': {
          const ordinal = show++;
          if (block) block.shows++;
          const { fontKey, fontName, size, paint, render, encoding } = state;
          if ((op !== 'TJ' && op !== 'Tj') || !block || !fontKey || !fontName || !encoding || !Number.isFinite(size) || size <= 0) break;
          const operands = showOperands(tokens, i, op === 'TJ', encoding);
          if (!operands) break;
          const record: TextOperation = {
            target: {
              source, stream: streamIndex, show: ordinal, before: normalizedOriginalText(operands.rawText),
              fontName, size, color: render === 0 ? paint?.hex : undefined, canFormat: false,
            },
            fontKey, paint, content, encoding, ...operands, showEnd: token.index + op.length,
          };
          operations.push(record);
          block.candidate = record;
          break;
        }
      }
    }
  }
  return operations;
}

export function inspectOriginalText(pdf: PDFDocument, source: number, text: string) {
  const matches = textOperations(pdf, source).filter(operation => operation.target.before === normalizedOriginalText(text));
  if (matches.length !== 1) throw locationError();
  const { target, encoding } = matches[0];
  return { ...target, characters: [...encoding.glyphs.values()].filter(glyph => [...glyph].length === 1).join('') };
}

type TextLocation = Pick<OriginalText, 'source' | 'stream' | 'show'>;
export function sameTextTarget(first: TextLocation, second: TextLocation) {
  return first.source === second.source && first.stream === second.stream && first.show === second.show;
}

function registerFont(pdf: PDFDocument, page: PDFPage, font: PDFFont) {
  // Page resources and font dictionaries may be inherited or shared by several pages.
  const resources = page.node.Resources()?.clone(pdf.context) ?? pdf.context.obj({});
  const fonts = resources.lookupMaybe(name('Font'), PDFDict)?.clone(pdf.context) ?? pdf.context.obj({});
  const previous = fonts.entries().find(([, ref]) => ref === font.ref)?.[0];
  if (previous) return previous.toString();
  const key = fonts.uniqueKey('HumpText');
  fonts.set(key, font.ref);
  resources.set(name('Font'), fonts);
  page.node.set(name('Resources'), resources);
  return key.toString();
}

function encodedShow(match: TextOperation, text: string, font?: PDFFont) {
  const { content, showStart, showEnd, rawText, operands, array, encoding } = match;
  const after = rawText.match(/^\s*/u)![0] + text + rawText.match(/\s*$/u)![0];
  const glyphs = [...after];
  const codes = new Map([...encoding.glyphs].map(([id, letter]) => [letter, id]));
  const encode = (value: string) => {
    if (font) return font.encodeText(value).toString();
    let hex = '<';
    for (const glyph of value) {
      const code = codes.get(glyph);
      if (code === undefined) throw new Error(t('missingOriginalGlyph'));
      hex += code.toString(16).padStart(encoding.unit * 2, '0');
    }
    return hex + '>';
  };
  if (!font && glyphs.length === [...rawText].length) {
    let cursor = showStart;
    let start = 0;
    const pieces: string[] = [];
    for (const { from, to, text: prior } of operands) {
      const end = start + [...prior].length;
      const next = glyphs.slice(start, end).join('');
      pieces.push(content.slice(cursor, from), next === prior ? content.slice(from, to) : encode(next));
      cursor = to;
      start = end;
    }
    return pieces.join('') + content.slice(cursor, showEnd);
  }
  return array ? `[${encode(after)}] TJ` : `${encode(after)} Tj`;
}

export async function applyReplacement(pdf: PDFDocument, edit: Replacement, fontFor: (text: string, font: TextFont) => Promise<PDFFont>) {
  const { target, after, font, size, color } = edit;
  if (!after.trim() || /[\r\n\u0000-\u001f]/.test(after)) throw new Error(t('validText'));
  const page = pdf.getPage(target.source);
  const refs = pageStreams(page);
  const match = textOperations(pdf, target.source).find(operation => sameTextTarget(operation.target, target));
  if (!match || match.target.before !== target.before) throw locationError();
  if ((font || size !== undefined || color) && !match.target.canFormat) throw new Error(t('sharedFormatLimit'));
  if (color && !match.target.color) throw new Error(t('unsupportedColor'));
  if (size !== undefined && (!Number.isFinite(size) || size <= 0)) throw new Error(t('invalidFontSize'));
  const { content, showStart, showEnd } = match;
  const prefix = [];
  const restore = [];
  const embedded = font ? await fontFor(after, font) : undefined;
  const text = embedded || after !== target.before ? encodedShow(match, after, embedded) : content.slice(showStart, showEnd);
  if (font || size !== undefined) {
    const fontKey = embedded ? registerFont(pdf, page, embedded) : match.fontKey;
    prefix.push(`${fontKey} ${size ?? match.target.size} Tf`);
    restore.push(`${match.fontKey} ${match.target.size} Tf`);
  }
  if (color) {
    prefix.push(colorComponents(color).join(' ') + ' rg');
    restore.push(match.paint!.operator);
  }
  const updated = content.slice(0, showStart) + '\n' + [...prefix, text, ...restore].join('\n') + '\n' + content.slice(showEnd);
  const stream = pdf.context.flateStream(Uint8Array.from(updated, char => char.charCodeAt(0)));
  refs[target.stream] = pdf.context.register(stream);
  page.node.set(name('Contents'), pdf.context.obj(refs));
}
