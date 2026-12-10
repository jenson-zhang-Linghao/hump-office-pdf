import { StandardFonts, type PDFDocument, type PDFFont } from 'pdf-lib';
import type { FontChoice } from './text-controls';
import { t } from './i18n';

const standardTextFonts = {
  helvetica: { label: 'Helvetica', standard: StandardFonts.Helvetica, css: 'Arial, Helvetica, sans-serif' },
  times: { label: 'Times Roman', standard: StandardFonts.TimesRoman, css: '"Times New Roman", Times, serif' },
  courier: { label: 'Courier', standard: StandardFonts.Courier, css: '"Courier New", Courier, monospace' },
} as const;

const chineseTextFonts = {
  'sans-sc': { label: 'notoSans', aliases: '思源黑体, Noto Sans SC, Source Han Sans', file: 'NotoSansSC.ttf', css: '"OwlOffice Noto Sans SC", "PingFang SC", sans-serif' },
  'serif-sc': { label: 'notoSerif', aliases: '思源宋体, Noto Serif SC, Source Han Serif', file: 'NotoSerifSC.ttf', css: '"OwlOffice Noto Serif SC", Songti, serif' },
  'ma-shan': { label: 'maShan', aliases: '马善政楷体, Ma Shan Zheng', file: 'fonts/MaShanZheng.ttf', css: '"OwlOffice Ma Shan Zheng", "OwlOffice Noto Sans SC", serif' },
  'zcool-xiaowei': { label: 'xiaoWei', aliases: '站酷小薇体, ZCOOL XiaoWei', file: 'fonts/ZCOOLXiaoWei.ttf', css: '"OwlOffice ZCOOL XiaoWei", "OwlOffice Noto Sans SC", serif' },
  'zcool-qingke': { label: 'qingKe', aliases: '站酷庆科黄油体, ZCOOL QingKe HuangYou', file: 'fonts/ZCOOLQingKeHuangYou.ttf', css: '"OwlOffice ZCOOL QingKe HuangYou", "OwlOffice Noto Sans SC", sans-serif' },
} as const;

const westernTextFonts = {
  ...standardTextFonts,
  inter: { label: 'Inter', file: 'fonts/Inter.ttf', css: '"OwlOffice Inter", Arial, sans-serif' },
  playfair: { label: 'Playfair Display', file: 'fonts/PlayfairDisplay.ttf', css: '"OwlOffice Playfair Display", Georgia, serif' },
  'plex-mono': { label: 'IBM Plex Mono', file: 'fonts/IBMPlexMono.ttf', css: '"OwlOffice IBM Plex Mono", "Courier New", monospace' },
} as const;

const fonts = { ...chineseTextFonts, ...westernTextFonts };
export type TextFont = keyof typeof fonts | 'auto';
export function textFontOptions(): FontChoice<TextFont>[] {
  return [
    { value: 'auto', label: t('auto') },
    ...Object.entries(chineseTextFonts).map(([value, { label, aliases }]) => ({
      value: value as TextFont, label: t(label), aliases, group: t('chineseFonts'), preview: { text: '字体', family: `"Font Preview ${value}", sans-serif` },
    })),
    ...Object.entries(westernTextFonts).map(([value, { label, css }]) => ({
      value: value as TextFont, label, group: t('westernFonts'), preview: { text: 'Aa Bb 123', family: css },
    })),
  ];
}

export function requiresUnicodeFont(text: string) {
  return !/^[ -~\n\r]*$/.test(text);
}

export function resolvedFont(value: TextFont, text: string): keyof typeof fonts {
  if (value === 'auto') return requiresUnicodeFont(text) ? 'sans-sc' : 'helvetica';
  if (value in chineseTextFonts) return value;
  if (!(value in standardTextFonts) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return value;
  if (!requiresUnicodeFont(text)) return value;
  return value === 'times' || value === 'playfair' ? 'serif-sc' : 'sans-sc';
}

export function textFontCss(font: TextFont | undefined, text: string) {
  return fonts[resolvedFont(font ?? 'auto', text)].css;
}

const dataByFile = new Map<string, Promise<ArrayBuffer>>();
function loadFont(file: string) {
  let data = dataByFile.get(file);
  if (!data) {
    data = fetch(import.meta.env.BASE_URL + file).then(response => {
      if (!response.ok) throw new Error(t('fontLoadError'));
      return response.arrayBuffer();
    }).catch(error => {
      dataByFile.delete(file);
      throw error;
    });
    dataByFile.set(file, data);
  }
  return data;
}

const coverageByFile = new Map<string, Promise<Set<number>>>();
export async function fontHasText(text: string, font: TextFont) {
  const entry = fonts[resolvedFont(font, text)];
  if ('standard' in entry) return true;
  let coverage = coverageByFile.get(entry.file);
  if (!coverage) {
    coverage = (async () => {
      const [data, { default: kit }] = await Promise.all([loadFont(entry.file), import('@pdf-lib/fontkit')]);
      return new Set(kit.create(new Uint8Array(data)).characterSet);
    })().catch(error => {
      coverageByFile.delete(entry.file);
      throw error;
    });
    coverageByFile.set(entry.file, coverage);
  }
  const supported = await coverage;
  return [...text].every(character => character === '\n' || supported.has(character.codePointAt(0)!));
}

export function pdfTextFonts(pdf: PDFDocument) {
  const embedded = new Map<keyof typeof fonts, Promise<PDFFont>>();
  return (text: string, font: TextFont = 'auto') => {
    const id = resolvedFont(font, text);
    let result = embedded.get(id);
    if (!result) {
      const entry = fonts[id];
      result = 'standard' in entry ? pdf.embedFont(entry.standard) : (async () => {
        const [data, { default: fontkit }] = await Promise.all([loadFont(entry.file), import('@pdf-lib/fontkit')]);
        pdf.registerFontkit(fontkit);
        return pdf.embedFont(data, { subset: true });
      })();
      embedded.set(id, result);
    }
    return result;
  };
}
