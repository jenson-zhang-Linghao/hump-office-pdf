import { currentLocale, localePath, setLocale, t, type Locale } from './i18n';
import './icons.css';
import './style.css';
import type { RenderTask, TextLayer } from 'pdfjs-dist';
import { annotationList, commentSummary, drawAnnotationBadges, orderedAnnotations } from './annotation-panel';
import { demo } from './demo';
import { Editor, isAnnotation, isAnnotationKind, isImageMark, type Annotation, type AnnotationKind, type Mark, type OriginalImage, type OriginalText, type Page, type Point, type Replacement, type State, type Value } from './model';
import { dragRotation, normalizeAngle, resizeMark, rotateMark, type ObjectHandle } from './object-transform';
import { exportPdf, openEditablePdf, paintPage, Source, textLayer, viewport, type View } from './pdf';
import { normalizedOriginalText, sameTextTarget } from './replace';
import { fontFamilyControl, textColorControl, textSizeControl } from './text-controls';
import { fontHasText, resolvedFont, textFontOptions, type TextFont } from './text-fonts';
import { selectedTextRange, selectionQuads } from './text-selection';
import { byId, drawOverlay, drawSelection, getWidgets, inlineTextInput, pointInView, signatureDialog, svg, widgetInput, type Widget } from './ui';

const modes = {
  view: ['readPdf', 'readHelp'],
  edit: ['readPdf', 'readyHelp'],
  annotate: ['annotationPdf', 'annotationHelp'],
  pages: ['organizePages', 'organizeHelp'],
  fill: ['fillAndSign', 'fillHelp'],
} as const;
const annotationHeadings = {
  highlight: ['highlightAnnotation', 'highlightStyle'],
  ink: ['inkAnnotation', 'inkStyle'],
  note: ['noteAnnotation', 'noteStyle'],
} as const;
type Mode = keyof typeof modes;
type Tool = 'select' | 'modify' | 'highlight' | 'ink' | 'note' | 'signature';
type Placement = { data: string; ratio: number };
type Scene = {
  page: Page;
  view: View;
  scale: number;
  frame: HTMLElement;
  layer: SVGGElement;
  badges: HTMLElement;
  controls: SVGGElement;
  hit: SVGRectElement;
  text?: HTMLElement;
  widgets: Widget[];
  images?: OriginalImage[];
  cancelDrag?: () => void;
};
const toolModes: Record<Tool, Mode> = {
  select: 'edit',
  modify: 'edit',
  highlight: 'annotate',
  ink: 'annotate',
  note: 'annotate',
  signature: 'fill',
};

const stage = byId('stage');
const area = byId('viewport');
const workbench = document.querySelector<HTMLElement>('.workbench')!;
const panel = byId('tool-panel');
const annotationNavigation = byId('annotation-navigation');
const previousAnnotation = byId<HTMLButtonElement>('previous-annotation');
const nextAnnotation = byId<HTMLButtonElement>('next-annotation');
const annotationPosition = byId<HTMLOutputElement>('annotation-position');
const annotateText = byId<HTMLButtonElement>('annotate-text');
const annotateSelection = byId<HTMLButtonElement>('annotate-selection');
const sidebar = byId('sidebar');
const modifyButton = byId<HTMLButtonElement>('modify');
const modifyLabel = modifyButton.querySelector('span')!;
const pageMenu = byId('page-menu');
const pageMenuTrigger = byId<HTMLButtonElement>('show-page-menu');
const pageMenuItems = new Map<HTMLButtonElement, HTMLButtonElement>();
const toolButtons = byId('ribbon').querySelectorAll<HTMLButtonElement>('button[data-tool]');
const thumbnails = byId('thumbnails');
const fileInput = byId<HTMLInputElement>('file-input');
const imageInput = byId<HTMLInputElement>('image-input');
const exportButton = byId<HTMLButtonElement>('export');
const numberInput = byId<HTMLInputElement>('page-number');
const notice = byId('notice');

let source: Source | undefined;
let editor: Editor | undefined;
let active = '';
let pageMenuAnchor: HTMLButtonElement | undefined;
let selected: string | undefined;
let originalSelection: { target: OriginalText; unit: number } | undefined;
let originalSelectionEpoch = 0;
const pendingOriginalEdits = new Set<Promise<void>>();
let inlineEdit: { id: string; finish: (cancel?: boolean) => void } | undefined;
let saveAnnotationText: (() => void) | undefined;
let mode: Mode = 'edit';
let tool: Tool = 'select';
let placement: Placement | undefined;
let imageReplacement: { session: Editor; id: string } | undefined;
const annotationColors: Record<AnnotationKind, string> = { highlight: '#e4ba2c', ink: '#245a47', note: '#ad6e2a' };
let zoom: number | 'width' | 'fit' = 'width';
let displayedZoom = 1;
let noticeTimer: number | undefined;
let scene: Scene | undefined;
let renderEpoch = 0;
let openEpoch = 0;
let thumbObserver: IntersectionObserver | undefined;
let pageRender: RenderTask | undefined;
let pageText: TextLayer | undefined;
let saving = false;
let loading = false;
let searchQuery = '';
let searchResults: { page: string; number: number; clip: string }[] = [];
let searchEpoch = 0;
let selectingWithPointer = false;
let languageEpoch = 0;

function report(message: string) {
  notice.textContent = message;
  notice.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 4200);
}
function message(error: unknown) {
  return error instanceof Error ? error.message : t('retry');
}
function disable(id: string, value: boolean) {
  byId<HTMLButtonElement>(id).disabled = value;
}
function currentPage() {
  return editor?.state.pages.find(page => page.id === active);
}
function updateChrome() {
  const pages = editor?.state.pages ?? [];
  const index = pages.findIndex(page => page.id === active);
  byId('filename').textContent = loading ? t('openingFile') : source?.title ?? t('noFile');
  byId('page-count').textContent = pages.length ? t('pageCount', { count: pages.length }) : '—';
  byId('total-pages').textContent = '/ ' + pages.length;
  byId('zoom-label').textContent = Math.round(displayedZoom * 100) + '%';
  byId('dirty').hidden = !editor || editor.state === editor.saved;
  numberInput.value = String(Math.max(1, index + 1));
  numberInput.max = String(pages.length);
  numberInput.disabled = !pages.length;
  exportButton.disabled = saving || loading || !source;
  exportButton.title = saving ? t('exporting') : t('exportPdf');
  exportButton.setAttribute('aria-busy', String(saving));
  disable('previous', index < 1);
  disable('next', index < 0 || index === pages.length - 1);
  disable('undo', !editor?.past.length || loading);
  disable('redo', !editor?.future.length || loading);
  for (const id of ['zoom-in', 'zoom-out', 'zoom-fit']) disable(id, !editor);
  updateToolbar();
  for (const [index, button] of [...thumbnails.querySelectorAll<HTMLButtonElement>('.thumb')].entries()) {
    button.setAttribute('aria-current', String(button.dataset.id === active));
    button.setAttribute('aria-label', t('pageLabel', { number: index + 1 }));
  }
}
function updateToolbar() {
  const pages = editor?.state.pages ?? [];
  const index = pages.findIndex(page => page.id === active);
  const unavailable = index < 0 || loading;
  for (const button of toolButtons) {
    button.disabled = unavailable;
    if (button !== modifyButton) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  }
  const modifying = tool === 'modify';
  modifyButton.dataset.active = String(modifying);
  modifyLabel.textContent = modifying ? t('exitModify') : t('modify');
  modifyButton.title = modifying ? t('exitModifyShortcut') : t('modify');
  if (modifying) modifyButton.setAttribute('aria-keyshortcuts', 'Escape');
  else modifyButton.removeAttribute('aria-keyshortcuts');
  for (const id of ['find', 'fill-form', 'show-annotations', 'rotate-left', 'rotate-right']) disable(id, unavailable);
  annotateText.disabled = unavailable;
  disable('page-up', unavailable || index === 0);
  disable('page-down', unavailable || index === pages.length - 1);
  disable('delete-page', unavailable || pages.length <= 1);
  pageMenuTrigger.disabled = unavailable;
  for (const [control, item] of pageMenuItems) item.disabled = control.disabled;
  byId('find').setAttribute('aria-pressed', String(mode === 'view'));
  byId('fill-form').setAttribute('aria-pressed', String(mode === 'fill' && tool === 'select'));
  byId('show-annotations').setAttribute('aria-pressed', String(mode === 'annotate' && tool === 'select'));
}
function redraw(draft?: Mark) {
  if (!scene || !editor || scene.page.id !== active) return;
  const marks: Mark[] = editor.state.marks.filter(mark => mark.page === active && mark.kind !== 'original-image');
  if (tool === 'modify') marks.unshift(...editableImages(scene));
  drawOverlay(scene.layer, scene.view, marks, draft, inlineEdit?.id, tool === 'modify');
  const annotations = orderedAnnotations(marks.map(mark => mark.id === draft?.id ? draft : mark));
  drawAnnotationBadges(scene.badges, scene.view, scene.scale, annotations, mark => selectAnnotation(mark, true));
  redrawSelection(draft);
}
function editableImages(current: Scene) {
  return (current.images ?? []).map(image => {
    const edit = editor?.state.marks.find(mark => mark.id === image.id);
    return edit?.kind === 'original-image' ? edit : image;
  }).filter(image => !image.deleted);
}
function findMark(id = selected) {
  return editor?.state.marks.find(mark => mark.id === id) ?? scene?.images?.find(image => image.id === id);
}
function inspectingObjects() {
  return tool === 'select' || tool === 'modify';
}
function redrawSelection(draft?: Mark) {
  if (!scene || scene.page.id !== active) return;
  for (const badge of scene.badges.querySelectorAll<HTMLButtonElement>('.annotation-badge')) {
    badge.disabled = tool !== 'select';
    badge.setAttribute('aria-pressed', String(badge.dataset.badgeFor === selected && tool === 'select'));
  }
  const mark = selected && selected !== inlineEdit?.id && inspectingObjects()
    ? (draft?.id === selected ? draft : findMark())
    : undefined;
  const preview = mark && scene.layer.querySelector<SVGGElement>(`[data-mark="${CSS.escape(mark.id)}"]`);
  drawSelection(scene.controls, scene.view, scene.scale, mark, preview ? preview.getBBox() : undefined);
}
function blurProperties() {
  const field = document.activeElement;
  if (field instanceof HTMLElement && field.matches('input,textarea,select') && panel.contains(field)) field.blur();
}
function selectObject(mark?: Mark) {
  const changed = selected !== mark?.id || Boolean(originalSelection);
  if (tool === 'modify') {
    if (originalSelection) blurProperties();
    clearOriginalSelection();
  }
  if (!changed) return;
  selected = mark?.id;
  redrawSelection();
  refreshTools();
}
function refreshTools() {
  finishAnnotationText();
  updateToolbar();
  const mark = findMark();
  updateAnnotationNavigation(isAnnotation(mark) ? mark : undefined);
  if (tool === 'modify' && originalSelection) {
    byId('tool-heading').textContent = t('originalProperties');
    byId('tool-subtitle').textContent = t('originalHelp');
    if (!panel.querySelector('.source-text-properties')) renderOriginalProperties(originalSelection);
    if (scene?.page.id === active && scene.images && !panel.querySelector('.image-list')) renderImageList(scene);
    return;
  }
  const [heading, subtitle] = modes[mode];
  byId('tool-heading').textContent = t(tool === 'modify' ? 'editPdf' : heading);
  byId('tool-subtitle').textContent = t(tool === 'modify' ? 'editHelp' : subtitle);
  panel.replaceChildren();
  if (mode === 'view') renderSearch();
  if (mode === 'fill') {
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = placement ? t('placeSignature') : scene?.widgets.length ? t('formFieldsHint') : t('noFormFields');
    panel.append(hint);
  }
  if (mode === 'annotate' || isAnnotation(mark)) renderAnnotations(isAnnotation(mark) ? mark : undefined);
  if (mark || mode === 'edit' || mode === 'fill') renderProperties(mark);
  if (tool === 'modify' && scene?.page.id === active && scene.images) renderImageList(scene);
}
function renderImageList(current: Scene) {
  const added = (editor?.state.marks ?? []).filter((mark): mark is Extract<Mark, { kind: 'image' }> => mark.kind === 'image' && mark.page === active);
  const images = [...editableImages(current), ...added];
  if (!images.length) return;
  const list = document.createElement('section');
  list.className = 'image-list';
  list.setAttribute('aria-label', t('imageList'));
  const heading = document.createElement('h3');
  heading.textContent = t('imageList');
  list.append(heading);
  for (const [index, image] of images.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button';
    button.setAttribute('aria-pressed', String(image.id === selected));
    button.textContent = t('imageLabel', {
      number: index + 1,
      width: Math.round(image.width * current.view.userUnit),
      height: Math.round(image.height * current.view.userUnit),
    });
    button.onclick = () => {
      selectObject(image);
      current.layer.querySelector(`[data-mark="${CSS.escape(image.id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      panel.querySelector<HTMLButtonElement>('.image-list button[aria-pressed=true]')?.focus({ preventScroll: true });
    };
    list.append(button);
  }
  panel.append(list);
}
function finishAnnotationText() {
  const save = saveAnnotationText;
  saveAnnotationText = undefined;
  save?.();
}
function focusAnnotationText() {
  panel.querySelector<HTMLTextAreaElement>('.annotation-editor textarea')?.focus();
}
function updateAnnotationNavigation(mark?: Annotation) {
  annotationNavigation.hidden = mode !== 'annotate' && !mark;
  if (annotationNavigation.hidden) return;
  const marks = orderedAnnotations(editor?.state.marks ?? []);
  const index = marks.findIndex(item => item.id === mark?.id);
  previousAnnotation.disabled = loading || index <= 0;
  nextAnnotation.disabled = loading || index >= marks.length - 1;
  annotationPosition.value = `${index < 0 ? '—' : index + 1} / ${marks.length}`;
}
function navigateAnnotation(delta: -1 | 1) {
  if (!editor || loading) return;
  const marks = orderedAnnotations(editor.state.marks);
  const index = marks.findIndex(mark => mark.id === selected);
  const target = marks[index + delta];
  if (!target) return;
  const control = delta < 0 ? previousAnnotation : nextAnnotation;
  const hadFocus = document.activeElement === control;
  selectAnnotation(target);
  if (hadFocus && control.disabled) (delta < 0 ? nextAnnotation : previousAnnotation).focus();
}
function revealAnnotation(id: string) {
  if (selected !== id || scene?.page.id !== active) return;
  scene.badges.querySelector(`[data-badge-for="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function selectAnnotation(mark: Annotation, focusText = false) {
  if (!editor || loading) return;
  if (mode !== 'annotate') setMode('annotate');
  else if (tool !== 'select') setTool('select');
  if (mark.page !== active) go(mark.page, mark.id);
  else {
    selected = mark.id;
    redrawSelection();
    refreshTools();
    revealAnnotation(mark.id);
  }
  panel.scrollTop = 0;
  if (focusText) focusAnnotationText();
}
function renderAnnotations(mark?: Annotation) {
  if (!editor) return;
  const kind = mark?.kind ?? (isAnnotationKind(tool) ? tool : undefined);
  if (kind) {
    const controls = document.createElement('div');
    controls.className = 'properties annotation-editor';
    const heading = document.createElement('h3');
    heading.textContent = t(mark && 'quote' in mark ? 'textAnnotation' : annotationHeadings[kind][mark ? 0 : 1]);
    if (mark) heading.textContent = `#${mark.number} ${heading.textContent}`;
    controls.append(heading);
    if (mark && 'quote' in mark) {
      const quote = document.createElement('blockquote');
      quote.className = 'annotation-quote';
      quote.setAttribute('aria-label', t('originalQuote'));
      quote.textContent = mark.quote;
      controls.append(quote);
    }
    textColorControl(controls, mark?.color ?? annotationColors[kind], value => {
      annotationColors[kind] = value;
      const current = editor?.state.marks.find(item => item.id === mark?.id);
      if (isAnnotation(current)) changeMark({ ...current, color: value });
    }, t('annotationColor'));
    if (mark) {
      const input = document.createElement('textarea');
      input.value = mark.comment;
      input.placeholder = t('commentPlaceholder');
      input.rows = 4;
      const save = () => {
        const current = editor?.state.marks.find(item => item.id === mark.id);
        if (!isAnnotation(current) || input.value === current.comment) return;
        const next = { ...current, comment: input.value };
        changeMark(next, false);
        const summary = panel.querySelector(`[data-annotation-id="${CSS.escape(mark.id)}"] .annotation-summary`);
        if (summary) summary.textContent = commentSummary(next);
      };
      saveAnnotationText = save;
      input.onchange = save;
      input.onkeydown = event => {
        if (event.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        input.blur();
      };
      propertyLabel(controls, t('annotationText'), input).className = 'text-property-stack';
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = t('commentAutosave');
      controls.append(hint);
    }
    panel.append(controls);
  }
  const marks = orderedAnnotations(editor.state.marks).filter(item => item.page === active);
  panel.append(annotationList(marks, mark?.id, item => selectAnnotation(item, true)));
}
function propertyLabel(parent: HTMLElement, label: string, control: HTMLElement) {
  const entry = document.createElement('label');
  entry.textContent = label;
  entry.append(control);
  parent.append(entry);
  return entry;
}
function propertyInput(parent: HTMLElement, label: string, kind: string, value: string, change: (value: string) => void, min?: number, max?: number) {
  const input = document.createElement('input');
  input.type = kind;
  input.value = value;
  if (kind === 'number') {
    input.step = 'any';
    input.onkeydown = event => { if (event.key === 'Enter') input.blur(); };
  }
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  input.onchange = () => {
    if (input.value && input.checkValidity()) {
      change(input.value);
      input.defaultValue = input.value;
    } else input.value = input.defaultValue;
  };
  propertyLabel(parent, label, input);
  return input;
}
const propertyNumber = (value: number) => String(Number(value.toFixed(2)));

function existingReplacement(target: OriginalText) {
  return editor?.state.replacements.find(edit => sameTextTarget(edit.target, target));
}
function changeOriginalText(target: OriginalText, patch: Partial<Omit<Replacement, 'target'>>) {
  if (!editor?.state.pages.some(page => page.source === target.source)) return;
  const previous = existingReplacement(target);
  const edit: Replacement = { target, after: target.before, ...previous, ...patch };
  if (edit.after === (previous?.after ?? target.before) && edit.font === previous?.font &&
      edit.size === previous?.size && edit.color === previous?.color) return;
  const others = editor.state.replacements.filter(item => !sameTextTarget(item.target, target));
  if (edit.after !== target.before || edit.font || edit.size !== undefined || edit.color) others.push(edit);
  apply({ replacements: others }, true);
}
function renderOriginalProperties(selection: NonNullable<typeof originalSelection>) {
  const { target, unit } = selection;
  const owner = editor;
  panel.replaceChildren();
  const properties = document.createElement('div');
  properties.className = 'properties source-text-properties';
  const text = document.createElement('textarea');
  const initial = existingReplacement(target);
  text.value = initial?.after ?? target.before;
  text.rows = 3;
  let fontInput: ReturnType<typeof fontFamilyControl<TextFont | ''>> | undefined;
  let revision = 0;
  async function commitTextAndFont() {
    const change = ++revision;
    const current = existingReplacement(target);
    const existing = current?.after ?? target.before;
    const after = text.value;
    let font = (fontInput?.value || undefined) as Replacement['font'];
    try {
      const duplicate = after !== existing && [...(scene?.text?.querySelectorAll('span[role=presentation]') ?? [])]
        .some(span => normalizedOriginalText(span.textContent ?? '') === normalizedOriginalText(after));
      if (duplicate) throw new Error(t('duplicateText'));
      if (!after.trim() || /[\x00-\x1f]/.test(after)) throw new Error(t('validText'));
      const needsFont = after !== target.before && [...after].some(character => !target.characters.includes(character));
      if (!font && needsFont) {
        if (!target.canFormat) throw new Error(t('sharedFontLimit'));
        font = /serif|song|mincho/i.test(target.fontName) ? 'serif-sc' : 'sans-sc';
      }
      if (font && (font !== current?.font || after !== existing)) {
        font = resolvedFont(font, after);
        if (!await fontHasText(after, font)) throw new Error(t('fontMissingGlyph'));
      }
      if (change !== revision || editor !== owner) return;
      fontInput?.setValue(font ?? '', Boolean(font && font !== current?.font));
      changeOriginalText(target, { after, font });
    } catch (error) {
      if (change !== revision || editor !== owner) return;
      text.value = existing;
      fontInput?.setValue(current?.font ?? '');
      report(message(error));
    }
  }
  const commit = () => {
    const edit = commitTextAndFont();
    pendingOriginalEdits.add(edit);
    void edit.finally(() => pendingOriginalEdits.delete(edit));
  };
  text.onchange = commit;
  text.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      text.blur();
    }
  };
  propertyLabel(properties, t('originalContent'), text).className = 'text-property-stack';
  if (target.canFormat) {
    const originalFont = target.fontName.replace(/^[A-Z]{6}\+/, '');
    const fontOptions = [
      { value: '' as const, label: t('originalFont', { name: originalFont }), group: t('originalFontGroup') },
      ...textFontOptions().filter(option => option.value !== 'auto'),
    ];
    fontInput = fontFamilyControl(properties, fontOptions, initial?.font ?? '', commit);
    textSizeControl(properties, Number(propertyNumber((initial?.size ?? target.size) * unit)),
      value => changeOriginalText(target, { size: propertyNumber(value) === propertyNumber(target.size * unit) ? undefined : value / unit }), 0.01);
    if (target.color) {
      textColorControl(properties, initial?.color ?? target.color,
        value => changeOriginalText(target, { color: value === target.color ? undefined : value }));
    }
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = target.canFormat
    ? t('originalStyleHelp')
    : t('sharedStyleHelp');
  properties.append(hint);
  panel.append(properties);
}

function renderProperties(mark?: Mark) {
  if (!mark || !editor) return;
  const properties = document.createElement('div');
  properties.className = 'properties';
  const heading = document.createElement('h3');
  const textStyle = mark.kind === 'text';
  heading.textContent = textStyle ? t('textStyle') : isImageMark(mark) ? t('imageProperties') : isAnnotation(mark) ? t('commentProperties') : t('objectProperties');
  if (!('quads' in mark)) properties.append(heading);
  function field(label: string, kind: string, value: string, change: (value: string) => void, min?: number, max?: number) {
    return propertyInput(properties, label, kind, value, change, min, max);
  }
  const view = scene?.page.id === active ? scene.view : undefined;
  const unit = view?.userUnit ?? 1;
  const number = propertyNumber;
  const setColor = (value: string) => changeMark({ ...mark, color: value });
  if (textStyle) {
    const fontInput = fontFamilyControl(properties, textFontOptions(), mark.font ?? 'auto', value => {
      const font = value === 'auto' ? value : resolvedFont(value, mark.text);
      fontInput.setValue(font, true);
      changeMark({ ...mark, font });
    });
    textSizeControl(properties, Number(number(mark.size * unit)), value => changeMark({ ...mark, size: value / unit }), 6, 144);
    textColorControl(properties, mark.color, setColor);
  }
  if (view && !('quads' in mark)) {
    const [vx, vy] = view.convertToViewportPoint(mark.x, mark.y);
    const coordinateHint = document.createElement('p');
    coordinateHint.className = 'hint';
    coordinateHint.textContent = t('originHint');
    properties.append(coordinateHint);
    const position = (x: number, y: number) => {
      const [pdfX, pdfY] = view.convertToPdfPoint(x, y);
      changeMark({ ...mark, x: pdfX, y: pdfY });
    };
    field('X（pt）', 'number', number(vx), value => position(Number(value), vy));
    field('Y（pt）', 'number', number(vy), value => position(vx, Number(value)));
    if ('width' in mark) {
      field(t('rotation'), 'number', number(normalizeAngle(view.rotation - mark.angle)), value => {
        changeMark(rotateMark(mark, view.rotation - Number(value)));
      });
    }
  }
  if (!textStyle && !isAnnotation(mark) && !isImageMark(mark)) field(t('color'), 'color', mark.color, setColor);
  if ('width' in mark) {
    field(t('width'), 'number', number(mark.width * unit), value => {
      const width = Number(value) / unit;
      changeMark({ ...mark, width, height: isImageMark(mark) ? mark.height * width / mark.width : mark.height });
    }, Math.min(4, mark.width * unit));
    field(t('height'), 'number', number(mark.height * unit), value => {
      const height = Number(value) / unit;
      changeMark({ ...mark, height, width: isImageMark(mark) ? mark.width * height / mark.height : mark.width });
    }, Math.min(4, mark.height * unit));
  }
  if (mark.kind === 'text') {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'button';
    edit.textContent = t('editText');
    edit.onclick = () => editMarkText(mark);
    properties.append(edit);
  }
  if (isImageMark(mark)) {
    const replace = document.createElement('button');
    replace.type = 'button';
    replace.className = 'button primary';
    replace.textContent = t('replaceImage');
    replace.onclick = () => {
      if (!editor) return;
      imageReplacement = { session: editor, id: mark.id };
      imageInput.click();
    };
    properties.append(replace);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button';
  remove.textContent = isAnnotation(mark) ? t('deleteAnnotation') : isImageMark(mark) ? t('deleteImage') : t('delete');
  remove.onclick = deleteMark;
  properties.append(remove);
  panel.append(properties);
}
function renderSearch() {
  const form = document.createElement('form');
  form.className = 'search-form';
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = t('findDocumentText');
  input.setAttribute('aria-label', t('findDocumentText'));
  input.value = searchQuery;
  const button = document.createElement('button');
  button.type = 'submit';
  button.className = 'button';
  button.textContent = t('find');
  button.disabled = !editor;
  form.append(input, button);
  form.onsubmit = event => {
    event.preventDefault();
    void search(input.value);
  };
  panel.append(form);
  if (!searchQuery) return;
  const count = document.createElement('p');
  count.className = 'search-result';
  count.textContent = searchResults.length ? t('resultsCount', { count: searchResults.length }) : t('noSearchMatch');
  panel.append(count);
  const list = document.createElement('div');
  list.className = 'search-results';
  for (const result of searchResults) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'button';
    item.textContent = t('pageLabel', { number: result.number }) + ' · ' + result.clip;
    item.onclick = () => go(result.page);
    list.append(item);
  }
  panel.append(list);
}
async function search(raw: string) {
  if (!source || !editor) return;
  const generation = ++searchEpoch;
  const query = raw.trim();
  const documentSource = source;
  const state = editor.state;
  const hits: typeof searchResults = [];
  try {
    for (const [index, page] of state.pages.entries()) {
      if (generation !== searchEpoch) return;
      if (!query) break;
      const proxy = await documentSource.page(page, state);
      const content = await proxy.getTextContent();
      const original = content.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
      const additions = state.marks.filter(item => item.page === page.id && item.kind === 'text').map(item => 'text' in item ? item.text : '').join(' ');
      const complete = original + ' ' + additions;
      const match = complete.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
      if (match !== -1) {
        const clip = complete.slice(Math.max(0, match - 13), match + query.length + 23).trim();
        hits.push({ page: page.id, number: index + 1, clip });
      }
    }
    if (generation !== searchEpoch) return;
    searchQuery = query;
    searchResults = hits;
    refreshTools();
    highlightSearch();
  } catch (error) {
    if (generation === searchEpoch) report(message(error));
  }
}
function highlightSearch() {
  const query = mode === 'view' ? searchQuery.toLocaleLowerCase() : '';
  for (const text of scene?.text?.querySelectorAll('span[role=presentation]') ?? []) {
    text.classList.toggle('search-hit', Boolean(query && text.textContent?.toLocaleLowerCase().includes(query)));
  }
}
function apply(patch: Partial<State>, rebuild = false) {
  if (!editor) return;
  editor.change(patch);
  updateChrome();
  if (rebuild) {
    renderThumbs();
    void renderPage().catch(renderProblem);
  } else redraw();
  refreshTools();
}
function setMode(value: Mode) {
  inlineEdit?.finish();
  clearOriginalSelection();
  mode = value;
  selected = undefined;
  placement = undefined;
  tool = 'select';
  updateChrome();
  refreshTools();
  if (scene) {
    configureScene(scene);
    renderFields(scene);
    redraw();
  }
  highlightSearch();
}
function setTool(value: Tool) {
  if (!editor) return;
  inlineEdit?.finish();
  clearOriginalSelection();
  if (value === 'signature') {
    signatureDialog((data, ratio) => placeSignature({ data, ratio }));
    return;
  }
  tool = value;
  placement = undefined;
  selected = undefined;
  if (scene) {
    configureScene(scene);
    renderFields(scene);
    if (value === 'modify') void inspectSceneImages(scene);
  }
  redraw();
  refreshTools();
}
function exitModify() {
  blurProperties();
  setTool('select');
  modifyButton.focus({ preventScroll: true });
}
function placeSignature(value: Placement) {
  setTool('select');
  tool = 'signature';
  placement = value;
  if (scene) {
    configureScene(scene);
    renderFields(scene);
  }
  refreshTools();
  report(t('placeSignature'));
}
function configureScene(current: Scene) {
  if (current.frame.dataset.tool !== tool) current.cancelDrag?.();
  current.frame.dataset.tool = tool;
  const drawing = !inspectingObjects();
  current.frame.classList.toggle('editing', drawing);
  current.hit.setAttribute('display', drawing ? 'inline' : 'none');
  if (tool !== 'select') annotateSelection.hidden = true;
}
function go(id: string, annotation?: string) {
  if (!editor?.state.pages.some(page => page.id === id)) return;
  if (active !== id) {
    inlineEdit?.finish();
    clearOriginalSelection();
    active = id;
    selected = annotation;
    area.scrollTop = 0;
    area.scrollLeft = 0;
    void renderPage().then(() => {
      if (annotation) revealAnnotation(annotation);
    }).catch(renderProblem);
  }
  updateChrome();
  refreshTools();
  const thumb = [...thumbnails.querySelectorAll<HTMLButtonElement>('.thumb')].find(button => button.dataset.id === id);
  if (thumb) {
    const top = thumb.offsetTop - thumbnails.offsetTop;
    if (top < thumbnails.scrollTop) thumbnails.scrollTop = top;
    if (top + thumb.offsetHeight > thumbnails.scrollTop + thumbnails.clientHeight) thumbnails.scrollTop = top + thumb.offsetHeight - thumbnails.clientHeight;
  }
}
function step(delta: number) {
  if (!editor) return;
  const pages = editor.state.pages;
  const next = pages[pages.findIndex(page => page.id === active) + delta];
  if (next) go(next.id);
}
function updatePage(change: (page: Page) => Page) {
  if (!editor) return;
  apply({ pages: editor.state.pages.map(page => page.id === active ? change(page) : page) }, true);
}
function movePage(id: string, position: number) {
  if (!editor) return;
  const pages = editor.state.pages.slice();
  const from = pages.findIndex(page => page.id === id);
  if (from < 0 || from === position || position < 0 || position >= pages.length) return;
  pages.splice(position, 0, ...pages.splice(from, 1));
  apply({ pages }, true);
}
function deletePage() {
  if (!editor || editor.state.pages.length <= 1) return;
  const pages = editor.state.pages.slice();
  const index = pages.findIndex(page => page.id === active);
  pages.splice(index, 1);
  const marks = editor.state.marks.filter(mark => mark.page !== active);
  active = pages[Math.min(index, pages.length - 1)].id;
  selected = undefined;
  apply({ pages, marks }, true);
}
function history(redo: boolean) {
  inlineEdit?.finish();
  finishAnnotationText();
  if (!editor || !(redo ? editor.future.length : editor.past.length)) return;
  if (redo) editor.redo();
  else editor.undo();
  if (!currentPage()) active = editor.state.pages[0].id;
  if (originalSelection && currentPage()?.source === originalSelection.target.source) panel.replaceChildren();
  else clearOriginalSelection();
  selected = undefined;
  renderThumbs();
  updateChrome();
  refreshTools();
  void renderPage().catch(renderProblem);
}
function renderThumbs() {
  const documentSource = source;
  const state = editor?.state;
  thumbObserver?.disconnect();
  thumbnails.replaceChildren();
  if (!state || !documentSource) return;
  const tasks = new Map<Element, () => Promise<void>>();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const task = tasks.get(entry.target);
      tasks.delete(entry.target);
      void task?.().catch(() => {});
    }
  }, { root: thumbnails, rootMargin: '100px' });
  thumbObserver = observer;
  for (const [index, page] of state.pages.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thumb';
    button.dataset.id = page.id;
    button.draggable = true;
    button.setAttribute('aria-label', t('pageLabel', { number: index + 1 }));
    button.setAttribute('aria-current', String(page.id === active));
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    const preview = document.createElement('span');
    preview.className = 'thumb-preview';
    const label = document.createElement('span');
    label.textContent = String(index + 1);
    button.append(preview, label);
    button.onclick = () => go(page.id);
    button.ondragstart = event => {
      event.dataTransfer?.setData('application/x-hump-page', page.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    };
    button.ondragover = event => {
      if (!event.dataTransfer?.types.includes('application/x-hump-page')) return;
      event.preventDefault();
      button.classList.add('drop-target');
    };
    button.ondragleave = () => button.classList.remove('drop-target');
    button.ondrop = event => {
      button.classList.remove('drop-target');
      const id = event.dataTransfer?.getData('application/x-hump-page');
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      movePage(id, index);
    };
    thumbnails.append(button);
    tasks.set(preview, async () => {
      if (!preview.isConnected) return;
      const original = await documentSource.page(page, state);
      const base = viewport(page, original);
      const scale = Math.min(88 / base.width, 94 / base.height);
      const view = viewport(page, original, scale);
      if (!preview.isConnected) return;
      const canvas = document.createElement('canvas');
      preview.replaceChildren(canvas);
      await paintPage(canvas, original, view, Math.min(window.devicePixelRatio, 2)).promise;
    });
    observer.observe(preview);
  }
}
function renderProblem(error: unknown) {
  if (error instanceof Error && error.name === 'RenderingCancelledException') return;
  report(message(error));
}
function cancelPageRender() {
  pageRender?.cancel();
  pageText?.cancel();
  pageRender = undefined;
  pageText = undefined;
}
async function renderPage() {
  inlineEdit?.finish();
  annotateSelection.hidden = true;
  const page = currentPage();
  if (!page || !editor || !source) return;
  const generation = ++renderEpoch;
  cancelPageRender();
  const original = await source.page(page, editor.state);
  if (generation !== renderEpoch) return;
  const base = viewport(page, original);
  const available = [area.clientWidth - (innerWidth <= 675 ? 34 : 66), area.clientHeight - 54];
  displayedZoom = zoom === 'width' ? Math.max(0.2, Math.min(620, available[0]) / base.width) :
    zoom === 'fit' ? Math.max(0.15, Math.min(available[0] / base.width, available[1] / base.height)) : zoom;
  const view = viewport(page, original, displayedZoom);
  const frame = document.createElement('div');
  frame.className = 'sheet';
  frame.style.width = view.width + 'px';
  frame.style.height = view.height + 'px';
  const canvas = document.createElement('canvas');
  const overlay = svg('svg', { class: 'pdf-overlay', viewBox: `0 0 ${base.width} ${base.height}` });
  const hit = svg('rect', { class: 'paper-hit', width: base.width, height: base.height });
  const layer = svg('g');
  const selection = svg('svg', { class: 'object-overlay', viewBox: `0 0 ${base.width} ${base.height}` });
  const controls = svg('g');
  const badges = document.createElement('div');
  badges.className = 'annotation-badges';
  selection.append(controls);
  overlay.append(hit, layer);
  frame.append(canvas, overlay, selection, badges);
  const next: Scene = { page, view: base, scale: displayedZoom, frame, layer, badges, controls, hit, widgets: [] };
  scene = next;
  stage.replaceChildren(frame);
  pageRender = paintPage(canvas, original, view, Math.min(window.devicePixelRatio, 2));
  void pageRender.promise.catch(renderProblem);
  const text = document.createElement('div');
  text.className = 'textLayer pdf-text';
  next.text = text;
  frame.append(text);
  pageText = textLayer(text, original, view);
  void pageText.render().then(() => {
    highlightSearch();
    highlightOriginalSelection();
  }).catch(error => {
    if (error?.name !== 'AbortException') renderProblem(error);
  });
  text.onclick = event => {
    if (tool !== 'modify') return;
    const match = (event.target as Element).closest('span[role=presentation]');
    if (match?.textContent) void selectOriginalText(next, match.textContent);
  };
  void getWidgets(original).then(widgets => {
    if (scene !== next) return;
    next.widgets = widgets;
    renderFields(next);
    if (mode === 'fill') refreshTools();
  }).catch(renderProblem);
  watchPointer(next);
  configureScene(next);
  redraw();
  updateChrome();
  if (tool === 'modify') await inspectSceneImages(next);
  if (selected) refreshTools();
}
async function inspectSceneImages(current: Scene) {
  if (current.images) return;
  const { id, source: index } = current.page;
  const images = await source?.images(index);
  if (scene !== current) return;
  current.images = (images ?? []).map(image => ({ ...image, page: id }));
  if (tool !== 'modify') return;
  redraw();
  refreshTools();
}
function renderFields(current: Scene) {
  if (!editor) return;
  const activeInputs = mode === 'fill' && tool === 'select';
  const old = current.frame.querySelector('.form-layer');
  const layer = document.createElement('div');
  layer.className = 'form-layer';
  for (const widget of current.widgets) {
    if (!activeInputs && !Object.hasOwn(editor.state.values, widget.fieldName)) continue;
    const [x1, y1] = current.view.convertToViewportPoint(widget.rect[0], widget.rect[1]);
    const [x2, y2] = current.view.convertToViewportPoint(widget.rect[2], widget.rect[3]);
    const field = widgetInput(widget, editor.state.values, value => updateField(widget.fieldName, value));
    field.style.left = Math.min(x1, x2) / current.view.width * 100 + '%';
    field.style.top = Math.min(y1, y2) / current.view.height * 100 + '%';
    field.style.width = Math.abs(x1 - x2) / current.view.width * 100 + '%';
    field.style.height = Math.abs(y1 - y2) / current.view.height * 100 + '%';
    field.style.fontSize = Math.max(8, 12 * displayedZoom) + 'px';
    if (!activeInputs) {
      field.style.pointerEvents = 'none';
      field.tabIndex = -1;
    }
    layer.append(field);
  }
  old?.remove();
  current.frame.append(layer);
}
function updateField(name: string, value: Value) {
  if (!editor || JSON.stringify(editor.state.values[name]) === JSON.stringify(value)) return;
  editor.change({ values: { ...editor.state.values, [name]: value } });
  updateChrome();
}
function highlightOriginalSelection() {
  const target = originalSelection?.target;
  const text = target ? normalizedOriginalText(existingReplacement(target)?.after ?? target.before) : undefined;
  for (const span of scene?.text?.querySelectorAll('span[role=presentation]') ?? []) {
    span.classList.toggle('source-text-selected', Boolean(target && target.source === scene?.page.source && normalizedOriginalText(span.textContent ?? '') === text));
  }
}
function clearOriginalSelection() {
  originalSelectionEpoch++;
  if (!originalSelection) return;
  originalSelection = undefined;
  highlightOriginalSelection();
}
async function selectOriginalText(current: Scene, before: string) {
  const { page } = current;
  if (!source || !editor) return;
  const epoch = ++originalSelectionEpoch;
  const original = source;
  const state = editor.state;
  try {
    const preview = await original.page(page, state);
    const content = await preview.getTextContent();
    const matches = content.items.filter(item => 'str' in item && item.str === before);
    if (matches.length !== 1) throw new Error(t('ambiguousText'));
    const text = normalizedOriginalText(before);
    const edit = state.replacements.find(item => item.target.source === page.source && normalizedOriginalText(item.after) === text);
    const target = edit?.target ?? await original.inspectText(page.source, before);
    if (epoch !== originalSelectionEpoch || scene?.page.id !== current.page.id || tool !== 'modify') return;
    const item = matches[0];
    const effectiveScale = 'height' in item ? item.height / (edit?.size ?? target.size) : 1;
    const unit = (effectiveScale > 0 && Number.isFinite(effectiveScale) ? effectiveScale : 1) * current.view.userUnit;
    originalSelection = { target, unit };
    selected = undefined;
    redrawSelection();
    panel.replaceChildren();
    refreshTools();
    highlightOriginalSelection();
  } catch (error) {
    if (epoch !== originalSelectionEpoch) return;
    clearOriginalSelection();
    refreshTools();
    report(message(error));
  }
}
function addMark(mark: Mark) {
  if (!editor) return;
  if (isAnnotation(mark)) mark = { ...mark, number: ++editor.annotationSequence };
  selected = mark.id;
  tool = 'select';
  placement = undefined;
  if (scene) {
    configureScene(scene);
    renderFields(scene);
  }
  apply({ marks: [...editor.state.marks, mark] });
}
function currentTextRange() {
  if (!scene?.text || scene.page.id !== active || tool !== 'select' || loading) return;
  return selectedTextRange(scene.text);
}
function positionSelectionAction() {
  const range = !selectingWithPointer && currentTextRange();
  const visible = area.getBoundingClientRect();
  const box = range && range.getBoundingClientRect();
  if (!box || box.bottom <= visible.top || box.top >= visible.bottom || box.right <= visible.left || box.left >= visible.right) {
    annotateSelection.hidden = true;
    return;
  }
  annotateSelection.hidden = false;
  const { width, height } = annotateSelection.getBoundingClientRect();
  const left = Math.min(innerWidth - width - 8, visible.right - width - 8, Math.max(visible.left + 8, box.left));
  const top = box.top - height - 6 >= visible.top ? box.top - height - 6 : Math.min(box.bottom + 6, visible.bottom - height - 8);
  annotateSelection.style.left = Math.max(8, left) + 'px';
  annotateSelection.style.top = Math.max(visible.top + 8, top) + 'px';
}
function addTextAnnotation() {
  const range = currentTextRange();
  const selection = document.getSelection();
  const quote = selection?.toString().trim();
  if (scene && range && quote) {
    const quads = selectionQuads(range, scene.frame, scene.view);
    if (quads.length) {
      const [x, y] = quads[0][0];
      selection?.removeAllRanges();
      annotateSelection.hidden = true;
      mode = 'annotate';
      addMark({
        kind: 'highlight', id: crypto.randomUUID(), page: active, color: annotationColors.highlight,
        angle: 0, x, y, quads, quote, comment: '',
      });
      focusAnnotationText();
      return;
    }
  }
  setMode('annotate');
  report(t('selectAnnotationText'));
}
function changeMark(mark: Mark, refreshPanel = true) {
  if (refreshPanel && isAnnotation(mark)) {
    finishAnnotationText();
    const latest = editor?.state.marks.find(item => item.id === mark.id);
    if (isAnnotation(latest)) mark = { ...mark, comment: latest.comment };
  }
  if (mark.kind === 'original-image' && editor) {
    const marks = editor.state.marks.filter(item => item.id !== mark.id);
    apply({ marks: [...marks, mark] }, true);
    return;
  }
  if (!editor?.state.marks.some(item => item.id === mark.id)) return;
  editor.change({ marks: editor.state.marks.map(item => item.id === mark.id ? mark : item) });
  updateChrome();
  redraw();
  if (refreshPanel) refreshTools();
}
function editMarkText(mark: Extract<Mark, { kind: 'text' }>) {
  if (!scene || scene.page.id !== mark.page || inlineEdit?.id === mark.id) return;
  inlineEdit?.finish();
  selected = mark.id;
  const current = scene;
  const input = inlineTextInput(current.frame, current.view, current.scale, mark);
  const finish = (cancel = false) => {
    if (inlineEdit?.finish !== finish) return;
    inlineEdit = undefined;
    input.remove();
    const value = input.value;
    if (!cancel && value.trim() && value !== mark.text) {
      const font = mark.font && mark.font !== 'auto' ? resolvedFont(mark.font, value) : mark.font;
      changeMark({ ...mark, text: value, font }, font !== mark.font);
    } else redraw();
  };
  inlineEdit = { id: mark.id, finish };
  input.onblur = () => finish();
  input.onkeydown = event => {
    if (event.isComposing || !(event.key === 'Escape' || event.key === 'Enter' && (event.metaKey || event.ctrlKey))) return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === 'Escape');
    area.focus({ preventScroll: true });
  };
  current.frame.append(input);
  redraw();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
function deleteMark() {
  if (!editor || !selected) return;
  const removed = findMark();
  selected = undefined;
  if (removed?.kind === 'original-image') changeMark({ ...removed, deleted: true });
  else apply({ marks: editor.state.marks.filter(item => item.id !== removed?.id) });
}
function watchPointer(current: Scene) {
  const getPoint = (event: PointerEvent) => pointInView(event, current.frame, current.view);
  const pdfPoint = (point: Point) => current.view.convertToPdfPoint(...point) as Point;
  const unit = current.view.userUnit;
  const seed = (point: Point) => {
    const [x, y] = pdfPoint(point);
    return { id: crypto.randomUUID(), page: current.page.id, x, y, angle: current.view.rotation, color: isAnnotationKind(tool) ? annotationColors[tool] : '#245a47' };
  };
  let drag: {
    pointer: number;
    begin: Point;
    kind: Tool;
    started: boolean;
    mark?: Mark;
    handle?: ObjectHandle;
    base: ReturnType<typeof seed>;
    points: Point[];
  } | undefined;
  current.cancelDrag = () => {
    if (!drag) return;
    const { pointer } = drag;
    drag = undefined;
    if (current.frame.hasPointerCapture(pointer)) current.frame.releasePointerCapture(pointer);
  };
  const draftAt = (point: Point, snap: boolean): Mark | undefined => {
    if (!drag) return;
    const [x, y] = drag.begin;
    const [rx, ry] = point;
    const { mark, handle, base } = drag;
    if (mark) {
      const start = pdfPoint(drag.begin);
      const end = pdfPoint(point);
      const delta: Point = [end[0] - start[0], end[1] - start[1]];
      if (handle && 'width' in mark) {
        return handle === 'rotate' ? dragRotation(mark, start, end, snap)
          : resizeMark(mark, handle, delta, isImageMark(mark) || snap);
      }
      return { ...mark, x: mark.x + delta[0], y: mark.y + delta[1] };
    }
    if (drag.kind === 'highlight') {
      const [left, top] = pdfPoint([Math.min(x, rx), Math.min(y, ry)]);
      const frame = { ...base, x: left, y: top, width: Math.abs(rx - x) / unit, height: Math.abs(ry - y) / unit };
      return { ...frame, kind: 'highlight', comment: '' };
    }
    if (drag.kind === 'ink') return { ...base, kind: 'ink', points: drag.points, comment: '' };
  };
  const markFromTarget = (target: Element) => {
    const id = target.closest('[data-mark]')?.getAttribute('data-mark');
    return id ? findMark(id) : undefined;
  };
  current.frame.onpointerdown = event => {
    const target = event.target as Element;
    if (scene !== current || !editor || event.button !== 0 || drag || target.closest('.form-layer, .inline-object-editor, .annotation-badge')) return;
    if (tool === 'modify' && target.closest('.pdf-text span[role=presentation]')) return;
    inlineEdit?.finish();
    const handle = target.getAttribute('data-object-handle') as ObjectHandle | null;
    const hit = handle ? findMark() : markFromTarget(target);
    const mark = tool === 'modify' && !isImageMark(hit) ? undefined : hit;
    const point = getPoint(event);
    if (inspectingObjects()) {
      selectObject(mark);
      if (!mark || 'quads' in mark) return;
    } else if (tool === 'note') {
      addMark({ ...seed(point), kind: 'note', comment: '' });
      focusAnnotationText();
      event.preventDefault();
      return;
    } else if (placement) {
      const width = Math.min(145, Math.max(24, current.view.width - point[0])) / unit;
      addMark({ ...seed(point), kind: 'image', data: placement.data, width, height: width / placement.ratio });
      event.preventDefault();
      return;
    }
    if (!mark && tool !== 'ink' && tool !== 'highlight') return;
    const started = !mark || Boolean(handle);
    drag = { pointer: event.pointerId, begin: point, mark, kind: tool, started, handle: handle ?? undefined, base: seed(point), points: [[0, 0]] };
    if (started) {
      current.frame.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
  };
  current.frame.onpointermove = event => {
    if (!drag || drag.pointer !== event.pointerId || scene !== current) return;
    const point = getPoint(event);
    if (!drag.started) {
      const distance = Math.hypot(point[0] - drag.begin[0], point[1] - drag.begin[1]) * current.scale;
      if (distance < 2) return;
      drag.started = true;
      current.frame.setPointerCapture(event.pointerId);
    }
    if (drag.kind === 'ink') drag.points.push([(point[0] - drag.begin[0]) / unit, (point[1] - drag.begin[1]) / unit]);
    redraw(draftAt(point, event.shiftKey));
  };
  current.frame.onpointerup = event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const point = getPoint(event);
    const draft = drag.started && scene === current ? draftAt(point, event.shiftKey) : undefined;
    const distance = Math.hypot(point[0] - drag.begin[0], point[1] - drag.begin[1]) * current.scale;
    const old = drag.mark;
    drag = undefined;
    if (!draft) return;
    if (old && distance >= 2 && draft !== old) changeMark(draft);
    else if (!old && (draft.kind === 'ink' ? draft.points.length > 2 : 'width' in draft && draft.width * unit >= 3 && draft.height * unit >= 3)) addMark(draft);
    else redraw();
  };
  current.frame.onpointerleave = () => { if (drag && !drag.started) drag = undefined; };
  const cancel = (event: PointerEvent) => {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    if (scene === current) redraw();
  };
  current.frame.onpointercancel = cancel;
  current.frame.onlostpointercapture = cancel;
  current.frame.onclick = event => {
    if (tool !== 'select' || scene !== current || !editor || currentTextRange()) return;
    const target = event.target as Element;
    if (target.closest('[data-mark], [data-object-handle], .form-layer, .inline-object-editor, .annotation-badge')) return;
    const paths = [...current.layer.querySelectorAll<SVGPathElement>('.text-highlight-mark path')];
    const point = new DOMPoint(event.clientX, event.clientY);
    const path = paths.reverse().find(item => {
      const matrix = item.getScreenCTM();
      return matrix && item.isPointInFill(point.matrixTransform(matrix.inverse()));
    });
    const mark = path && markFromTarget(path);
    if (isAnnotation(mark)) selectAnnotation(mark);
  };
  current.frame.ondblclick = event => {
    if (tool !== 'select' || !editor) return;
    const mark = markFromTarget(event.target as Element);
    if (isAnnotation(mark)) focusAnnotationText();
    else if (mark?.kind === 'text') editMarkText(mark);
  };
}
function setSidebar(visible: boolean) {
  if (!visible && !pageMenu.hidden) closePageMenu();
  sidebar.hidden = !visible;
  byId('show-sidebar').hidden = visible;
  workbench.classList.toggle('sidebar-hidden', !visible);
}
async function load(data: Uint8Array, filename: string) {
  const generation = ++openEpoch;
  loading = true;
  updateChrome();
  try {
    const opened = await openEditablePdf(data);
    const { original } = opened;
    if (generation !== openEpoch) {
      await original.destroy();
      return;
    }
    if (!original.numPages) {
      await original.destroy();
      throw new Error(t('unreadablePdf'));
    }
    finishAnnotationText();
    const previous = source;
    source = new Source(opened.data, original, filename);
    const pages: Page[] = Array.from({ length: original.numPages }, (_, index) => ({ id: 'page-' + index, source: index, turn: 0 }));
    editor = new Editor({ pages, marks: opened.marks, values: {}, replacements: [] }, opened.sequence);
    active = pages[0].id;
    selected = undefined;
    searchEpoch++;
    searchQuery = '';
    searchResults = [];
    zoom = 'width';
    scene = undefined;
    area.scrollTop = 0;
    area.scrollLeft = 0;
    loading = false;
    setMode('edit');
    renderThumbs();
    const rendered = renderPage();
    previous?.dispose();
    await rendered;
  } catch (error) {
    if (generation !== openEpoch) return;
    if (!editor) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.dataset.i18n = 'openOrDrop';
      empty.textContent = t('openOrDrop');
      stage.replaceChildren(empty);
    }
    if (error instanceof Error && error.name === 'PasswordException') report(t('lockedPdf'));
    else if (error instanceof Error && error.name === 'InvalidPDFException') report(t('invalidPdf'));
    else report(message(error));
  } finally {
    if (generation === openEpoch) {
      loading = false;
      updateChrome();
    }
  }
}
async function openFile(file?: File) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
    report(t('choosePdf'));
    return;
  }
  inlineEdit?.finish();
  blurProperties();
  saveAnnotationText?.();
  await Promise.all(pendingOriginalEdits);
  if (editor && editor.saved !== editor.state && !window.confirm(t('discardPrompt'))) return;
  try {
    await load(new Uint8Array(await file.arrayBuffer()), file.name);
  } catch (error) {
    report(message(error));
  }
}
async function download() {
  inlineEdit?.finish();
  blurProperties();
  saveAnnotationText?.();
  if (!editor || !source || saving || loading) return;
  const target = source;
  const session = editor;
  saving = true;
  updateChrome();
  try {
    await Promise.all(pendingOriginalEdits);
    if (editor !== session) return;
    const state = session.state;
    const data = await exportPdf(target, state, session.annotationSequence);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(data)], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = target.title.replace(/\.pdf$/i, '') + t('editedSuffix');
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    session.saved = state;
    report(t('exportSuccess'));
  } catch (error) {
    report(message(error));
  } finally {
    saving = false;
    updateChrome();
  }
}
async function loadImage(file?: File, replacement?: typeof imageReplacement) {
  if (!file || !replacement || replacement.session !== editor) return;
  const page = active;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' :
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'image/png' : undefined;
    if (!mime) throw new Error(t('imageTypeError'));
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      // Normalize orientation and transparency so the preview and exported file match.
      const size = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * size));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * size));
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      if (replacement.session !== editor || active !== page) return;
      const target = findMark(replacement.id);
      if (isImageMark(target) && target.page === active && (target.kind !== 'original-image' || !target.deleted)) {
        changeMark({ ...target, data: canvas.toDataURL(mime, 0.92) });
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    report(message(error));
  }
}
function changeZoom(value: typeof zoom) {
  zoom = value;
  void renderPage().catch(renderProblem);
}
function zoomBy(delta: number) {
  const value = Math.round(displayedZoom * 10 + delta) / 10;
  changeZoom(Math.max(0.15, Math.min(3, value)));
}
function focusSearch() {
  setMode('view');
  panel.querySelector('input')?.focus();
}
async function changeLanguage(language: Locale) {
  const version = ++languageEpoch;
  if (language === currentLocale()) return;
  blurProperties();
  finishAnnotationText();
  inlineEdit?.finish();
  if (pendingOriginalEdits.size) {
    await Promise.all(pendingOriginalEdits);
    if (version !== languageEpoch) return;
  }
  setLocale(language);
  notice.hidden = true;
  for (const [control, item] of pageMenuItems) item.lastChild!.textContent = control.title;
  panel.replaceChildren();
  updateChrome();
  refreshTools();
  redraw();
}
const languageLink = byId<HTMLAnchorElement>('language-switch');
languageLink.onclick = event => {
  if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  const language = currentLocale() === 'en' ? 'zh-CN' : 'en';
  window.history.pushState(null, '', localePath(language));
  void changeLanguage(language);
};
window.addEventListener('popstate', () => {
  const english = localePath('en');
  const path = location.pathname;
  void changeLanguage([english, english.slice(0, -1), english + 'index.html'].includes(path) ? 'en' : 'zh-CN');
});
for (const button of toolButtons) {
  button.onclick = () => {
    const next = button.dataset.tool as Tool;
    if (next === 'modify' && tool === 'modify') {
      exitModify();
      return;
    }
    if (mode !== toolModes[next]) setMode(toolModes[next]);
    setTool(next);
  };
}
const pageActions: Record<string, () => void> = {
  'rotate-left': () => updatePage(page => ({ ...page, turn: (page.turn + 270) % 360 })),
  'rotate-right': () => updatePage(page => ({ ...page, turn: (page.turn + 90) % 360 })),
  'page-up': () => movePage(active, (editor?.state.pages.findIndex(page => page.id === active) ?? 0) - 1),
  'page-down': () => movePage(active, (editor?.state.pages.findIndex(page => page.id === active) ?? 0) + 1),
  'delete-page': deletePage,
};
for (const [id, run] of Object.entries(pageActions)) {
  const control = byId<HTMLButtonElement>(id);
  control.onclick = () => {
    if (mode !== 'pages') setMode('pages');
    run();
  };
  const item = document.createElement('button');
  item.type = 'button';
  item.role = 'menuitem';
  item.tabIndex = -1;
  item.dataset.pageAction = id;
  item.append(control.querySelector('.icon')!.cloneNode(), control.title);
  item.onclick = () => {
    const fromThumbnail = Boolean(pageMenuAnchor?.dataset.id);
    closePageMenu();
    control.click();
    const target = fromThumbnail ? thumbnails.querySelector<HTMLButtonElement>('.thumb[aria-current="true"]') : pageMenuTrigger;
    target?.focus();
  };
  pageMenuItems.set(control, item);
  pageMenu.append(item);
}
function openPageMenu(anchor: HTMLButtonElement, x: number, y: number) {
  if (pageMenuTrigger.disabled) return;
  if (anchor.dataset.id) go(anchor.dataset.id);
  pageMenuAnchor?.setAttribute('aria-expanded', 'false');
  pageMenuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  pageMenu.hidden = false;
  const { width, height } = pageMenu.getBoundingClientRect();
  pageMenu.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + 'px';
  pageMenu.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + 'px';
  pageMenu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
}
function closePageMenu(returnFocus = false) {
  pageMenu.hidden = true;
  pageMenuAnchor?.setAttribute('aria-expanded', 'false');
  if (returnFocus) pageMenuAnchor?.focus();
  pageMenuAnchor = undefined;
}
pageMenuTrigger.onclick = () => {
  if (pageMenuAnchor === pageMenuTrigger) {
    closePageMenu();
    return;
  }
  const rect = pageMenuTrigger.getBoundingClientRect();
  openPageMenu(pageMenuTrigger, rect.left, rect.bottom + 4);
};
thumbnails.oncontextmenu = event => {
  const thumb = (event.target as Element).closest<HTMLButtonElement>('.thumb');
  if (!thumb || pageMenuTrigger.disabled) return;
  event.preventDefault();
  const rect = thumb.getBoundingClientRect();
  openPageMenu(thumb, event.clientX || rect.left, event.clientY || rect.bottom + 4);
};
sidebar.addEventListener('keydown', event => {
  if (pageMenuTrigger.disabled || !(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) return;
  event.preventDefault();
  const anchor = (event.target as Element).closest<HTMLButtonElement>('.thumb') ?? pageMenuTrigger;
  const rect = anchor.getBoundingClientRect();
  openPageMenu(anchor, rect.left, rect.bottom + 4);
});
document.addEventListener('pointerdown', event => {
  if (pageMenu.hidden || event.composedPath().includes(pageMenu) || event.composedPath().includes(pageMenuTrigger)) return;
  closePageMenu();
});
pageMenu.addEventListener('keydown', event => {
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    event.stopPropagation();
    closePageMenu(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...pageMenu.querySelectorAll<HTMLButtonElement>('button:enabled')];
  const index = items.findIndex(item => item === document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
});
byId('find').onclick = focusSearch;
byId('fill-form').onclick = () => setMode('fill');
byId('show-annotations').onclick = () => setMode('annotate');
previousAnnotation.onclick = () => navigateAnnotation(-1);
nextAnnotation.onclick = () => navigateAnnotation(1);
for (const button of [annotateText, annotateSelection]) {
  button.onpointerdown = event => {
    if (currentTextRange()) event.preventDefault();
  };
  button.onclick = addTextAnnotation;
}
document.addEventListener('selectionchange', positionSelectionAction);
area.addEventListener('scroll', positionSelectionAction, { passive: true });
document.addEventListener('pointerdown', event => {
  if (!event.defaultPrevented && event.button === 0) {
    selectingWithPointer = true;
    annotateSelection.hidden = true;
  }
});
const endTextSelection = () => {
  selectingWithPointer = false;
  requestAnimationFrame(positionSelectionAction);
};
document.addEventListener('pointerup', endTextSelection);
document.addEventListener('pointercancel', endTextSelection);
byId('open').onclick = () => fileInput.click();
fileInput.onchange = () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  void openFile(file);
};
imageInput.onchange = () => {
  const file = imageInput.files?.[0];
  imageInput.value = '';
  const replacement = imageReplacement;
  imageReplacement = undefined;
  void loadImage(file, replacement);
};
imageInput.oncancel = () => { imageReplacement = undefined; };
exportButton.onclick = () => { void download(); };
byId('undo').onclick = () => history(false);
byId('redo').onclick = () => history(true);
byId('previous').onclick = () => step(-1);
byId('next').onclick = () => step(1);
byId('zoom-out').onclick = () => zoomBy(-1);
byId('zoom-in').onclick = () => zoomBy(1);
byId('zoom-fit').onclick = () => changeZoom('fit');
byId('hide-sidebar').onclick = () => setSidebar(false);
byId('show-sidebar').onclick = () => setSidebar(true);
numberInput.onchange = () => {
  const pages = editor?.state.pages;
  const value = numberInput.valueAsNumber;
  if (pages && Number.isInteger(value) && pages[value - 1]) go(pages[value - 1].id);
  else updateChrome();
};
numberInput.onkeydown = event => { if (event.key === 'Enter') numberInput.blur(); };
new ResizeObserver(() => {
  if (typeof zoom !== 'number' && !inlineEdit && !area.querySelector('.form-layer :focus')) void renderPage().catch(renderProblem);
}).observe(area);
document.fonts.addEventListener('loadingdone', () => redrawSelection());
document.addEventListener('keydown', event => {
  if (byId<HTMLDialogElement>('dialog').open || !pageMenu.hidden) return;
  const inField = (event.target as Element).closest?.('input,textarea,select,[contenteditable]');
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (command && key === 's') {
    event.preventDefault();
    void download();
  } else if (command && key === 'f' && editor) {
    event.preventDefault();
    focusSearch();
  } else if (command && (key === 'z' || key === 'y') && !inField) {
    event.preventDefault();
    history(event.shiftKey || key === 'y');
  } else if (key === 'escape' && tool === 'modify' && !event.isComposing && !event.defaultPrevented) {
    event.preventDefault();
    exitModify();
  } else if (key === 'escape' && !inField) {
    if (currentTextRange()) document.getSelection()?.removeAllRanges();
    else setTool('select');
  }
  else if ((key === 'delete' || key === 'backspace') && selected && !inField) {
    event.preventDefault();
    deleteMark();
  }
});
document.addEventListener('dragover', event => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  document.body.classList.add('dragging-file');
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.body.classList.remove('dragging-file');
});
document.addEventListener('drop', event => {
  document.body.classList.remove('dragging-file');
  const file = event.dataTransfer?.files[0];
  if (!file) return;
  event.preventDefault();
  void openFile(file);
});
if (window.matchMedia('(max-width: 675px)').matches) setSidebar(false);
updateChrome();
refreshTools();
void demo().then(data => load(data, 'Studio project brief.pdf')).catch(renderProblem);
