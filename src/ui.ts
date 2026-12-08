import { t } from './i18n';
import type { PDFPageProxy } from 'pdfjs-dist';
import { isImageMark, offset, type HighlightQuad, type Mark, type Point, type Value } from './model';
import { resizeDirections } from './object-transform';
import type { View } from './pdf';
import { textFontCss } from './text-fonts';

export function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

function markTransform(view: View, mark: Mark) {
  const [x, y] = view.convertToViewportPoint(mark.x, mark.y);
  return `translate(${x} ${y}) rotate(${mark.kind === 'note' ? 0 : view.rotation - mark.angle}) scale(${view.userUnit})`;
}

function highlightPath(view: View, quads: HighlightQuad[]) {
  return quads.map(([first, second, third, fourth]) => {
    const polygon = [first, second, fourth, third].map(point => view.convertToViewportPoint(...point).join(' '));
    return `M ${polygon.join(' L ')} Z`;
  }).join(' ');
}

function imageHoverFrame(view: View, image: Extract<Mark, { kind: 'image' | 'original-image' }>) {
  const corner = (right: number, down: number) =>
    view.convertToViewportPoint(...offset(image.x, image.y, image.angle, right, down)) as Point;
  let corners = [corner(0, 0), corner(image.width, 0), corner(image.width, image.height), corner(0, image.height)];
  const clip = (axis: 0 | 1, edge: number, sign: 1 | -1) => {
    const inside = (point: Point) => sign * (point[axis] - edge) >= 0;
    const clipped: Point[] = [];
    for (const [index, end] of corners.entries()) {
      const start = corners[(index + corners.length - 1) % corners.length];
      if (inside(start) !== inside(end)) {
        const ratio = (edge - start[axis]) / (end[axis] - start[axis]);
        clipped.push([start[0] + ratio * (end[0] - start[0]), start[1] + ratio * (end[1] - start[1])]);
      }
      if (inside(end)) clipped.push(end);
    }
    corners = clipped;
  };
  clip(0, 0, 1);
  clip(0, view.width, -1);
  clip(1, 0, 1);
  clip(1, view.height, -1);
  if (corners.length < 3) return;
  const points = corners.map(([x, y]) => [Math.max(1, Math.min(view.width - 1, x)), Math.max(1, Math.min(view.height - 1, y))].join(','));
  return svg('polygon', { class: 'image-hover-frame', points: points.join(' '), 'aria-hidden': 'true' });
}

export function drawOverlay(layer: SVGGElement, view: View, marks: Mark[], draft?: Mark, hidden?: string, imageEditing = false) {
  layer.replaceChildren();
  const visible = draft && !marks.some(mark => mark.id === draft.id) ? [...marks, draft] : marks;
  for (const original of visible) {
    const mark = original.id === draft?.id ? draft : original;
    if (mark.id === hidden) continue;
    const group = svg('g', { transform: markTransform(view, mark), 'data-mark': mark.id });
    if (isImageMark(mark)) group.classList.add('image-mark');
    if (mark.kind === 'text') {
      const element = svg('text', { fill: mark.color, 'font-size': mark.size, 'font-family': textFontCss(mark.font, mark.text), 'xml:space': 'preserve' });
      mark.text.split('\n').forEach((line, index) => {
        const row = svg('tspan', { x: 0, y: mark.size * (0.82 + index * 1.35) });
        row.textContent = line || ' ';
        element.append(row);
      });
      group.append(element);
    } else if (mark.kind === 'rect') {
      group.append(svg('rect', { width: mark.width, height: mark.height, fill: 'transparent', stroke: mark.color, 'stroke-width': 1.5 }));
    } else if (mark.kind === 'highlight') {
      group.classList.add('highlight-mark');
      if ('quads' in mark) {
        group.removeAttribute('transform');
        group.classList.add('text-highlight-mark');
        group.append(svg('path', { d: highlightPath(view, mark.quads), fill: mark.color, opacity: 0.36 }));
      } else group.append(svg('rect', { width: mark.width, height: mark.height, fill: mark.color, opacity: 0.36 }));
    } else if (mark.kind === 'ink') {
      group.append(svg('polyline', { points: mark.points.map(point => point.join(',')).join(' '), stroke: mark.color, fill: 'none', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    } else if (mark.kind === 'image') {
      group.append(svg('image', { width: mark.width, height: mark.height, href: mark.data, preserveAspectRatio: 'none' }));
    } else if (mark.kind === 'original-image') {
      group.classList.add('original-image-mark');
      group.append(svg('rect', { width: mark.width, height: mark.height, fill: 'transparent' }));
    } else if (mark.kind === 'note') {
      group.classList.add('note-mark');
      group.append(svg('rect', { x: -8, y: -8, width: 16, height: 16, rx: 3, fill: mark.color }));
      group.append(svg('path', { d: 'M -4 -3 H 4 M -4 0 H 4 M -4 3 H 1', stroke: 'white', 'stroke-width': 1 }));
    }
    layer.append(group);
    if (imageEditing && isImageMark(mark)) {
      const frame = imageHoverFrame(view, mark);
      if (frame) layer.append(frame);
    }
  }
}

export function drawSelection(layer: SVGGElement, view: View, scale: number, mark?: Mark, bounds?: DOMRect) {
  layer.replaceChildren();
  if (!mark || !bounds) return;
  if ('quads' in mark) {
    layer.append(svg('path', { class: 'selection-outline', d: highlightPath(view, mark.quads) }));
    return;
  }
  const drawing = svg('g', { transform: markTransform(view, mark) });
  const pixel = 1 / (scale * view.userUnit);
  if (!('width' in mark)) {
    const pad = 3 * pixel;
    drawing.append(svg('rect', {
      class: 'selection-outline', x: bounds.x - pad, y: bounds.y - pad,
      width: bounds.width + 2 * pad, height: bounds.height + 2 * pad,
    }));
    layer.append(drawing);
    return;
  }

  const { width, height } = mark;
  drawing.append(svg('rect', { class: 'selection-outline', width, height }));
  const rotation = view.rotation - mark.angle;
  const rotatorY = -23 * pixel;
  drawing.append(svg('line', { class: 'rotation-stem', x1: width / 2, y1: 0, x2: width / 2, y2: rotatorY }));
  const rotationHandle = svg('circle', {
    class: 'object-handle rotate-handle', cx: width / 2, cy: rotatorY, r: 5 * pixel,
    'data-object-handle': 'rotate',
  });
  drawing.append(rotationHandle);

  for (const [handle, [dx, dy]] of Object.entries(resizeDirections)) {
    if (isImageMark(mark) && !(dx && dy)) continue;
    const side = 8 * pixel;
    const x = width * (dx + 1) / 2;
    const y = height * (dy + 1) / 2;
    const position = Math.round((Math.atan2(dy, dx) * 180 / Math.PI + rotation) / 45);
    drawing.append(svg('rect', {
      class: 'object-handle', x: x - side / 2, y: y - side / 2, width: side, height: side,
      'data-object-handle': handle,
      style: 'cursor:' + ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][((position % 4) + 4) % 4],
    }));
  }
  layer.append(drawing);
}

export function inlineTextInput(frame: HTMLElement, view: View, zoom: number, mark: Extract<Mark, { kind: 'text' }>) {
  const input = document.createElement('textarea');
  const [x, y] = view.convertToViewportPoint(mark.x, mark.y);
  const size = mark.size * zoom * view.userUnit;
  input.className = 'inline-object-editor';
  input.setAttribute('aria-label', t('inlineText'));
  input.title = t('inlineShortcuts');
  input.wrap = 'off';
  input.maxLength = 1000;
  input.value = mark.text;
  input.style.left = x * zoom + 'px';
  input.style.top = y * zoom + 'px';
  input.style.transform = `rotate(${view.rotation - mark.angle}deg)`;
  input.style.color = mark.color;
  input.style.fontSize = size + 'px';

  const context = document.createElement('canvas').getContext('2d')!;
  const measure = () => {
    const family = textFontCss(mark.font, input.value);
    input.style.fontFamily = family;
    context.font = `${size}px ${family}`;
    const lines = input.value.split('\n');
    const width = Math.max(...lines.map(line => context.measureText(line).width));
    input.style.width = Math.min(Math.max(80, frame.clientWidth), Math.max(80, Math.ceil(width + 14))) + 'px';
    input.style.height = Math.min(Math.max(36, frame.clientHeight), Math.ceil(lines.length * size * 1.35 + 2)) + 'px';
  };
  input.addEventListener('input', measure);
  measure();
  void document.fonts.ready.then(() => { if (input.isConnected) measure(); });
  return input;
}

export type Widget = {
  fieldName: string;
  fieldType: string;
  rect: [number, number, number, number];
  readOnly?: boolean;
  multiLine?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  multiSelect?: boolean;
  hidden?: boolean;
  exportValue?: string;
  buttonValue?: string;
  alternativeText?: string;
  fieldValue?: Value;
  maxLen?: number;
  options?: { displayValue: string; exportValue: string }[];
};

export async function getWidgets(page: PDFPageProxy) {
  const annotations = await page.getAnnotations();
  return (annotations as Widget[]).filter(item =>
    !item.hidden && item.fieldName && (item.fieldType === 'Tx' || item.fieldType === 'Ch' || item.checkBox || item.radioButton));
}

export function widgetInput(widget: Widget, values: Record<string, Value>, save: (value: Value) => void) {
  const value = values[widget.fieldName] ?? widget.fieldValue ?? '';
  let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (widget.checkBox || widget.radioButton) {
    input = document.createElement('input');
    input.type = widget.checkBox ? 'checkbox' : 'radio';
    input.name = widget.fieldName;
    input.checked = widget.checkBox
      ? value === true || (typeof value === 'string' && value !== '' && value !== 'Off')
      : value === widget.buttonValue;
    const control = input;
    input.onchange = () => save(widget.checkBox ? control.checked : widget.buttonValue ?? '');
  } else if (widget.fieldType === 'Ch') {
    const control = document.createElement('select');
    control.multiple = Boolean(widget.multiSelect);
    if (!control.multiple) {
      const placeholder = new Option(t('chooseOption'), '');
      placeholder.dataset.i18n = 'chooseOption';
      control.add(placeholder);
    }
    for (const option of widget.options ?? []) control.add(new Option(option.displayValue, option.exportValue));
    for (const option of control.options) option.selected = Array.isArray(value) ? value.includes(option.value) : value === option.value;
    control.onchange = () => save(control.multiple ? Array.from(control.selectedOptions, option => option.value) : control.value);
    input = control;
  } else {
    input = widget.multiLine ? document.createElement('textarea') : document.createElement('input');
    input.value = typeof value === 'string' ? value : '';
    if (widget.maxLen) input.maxLength = widget.maxLen;
    const control = input;
    input.oninput = () => save(control.value);
    input.onchange = () => save(control.value);
  }
  input.setAttribute('aria-label', widget.alternativeText || widget.fieldName);
  input.disabled = Boolean(widget.readOnly);
  return input;
}

export function pointInView(event: PointerEvent | MouseEvent, element: Element, view: View): Point {
  const frame = element.getBoundingClientRect();
  return [(event.clientX - frame.left) * view.width / frame.width, (event.clientY - frame.top) * view.height / frame.height];
}

type DialogBody = {
  title: Parameters<typeof t>[0];
  help: Parameters<typeof t>[0];
  setup: (element: HTMLElement) => () => void | Promise<void>;
};

export function showDialog({ title, help, setup }: DialogBody) {
  const dialog = byId<HTMLDialogElement>('dialog');
  const form = byId<HTMLFormElement>('dialog-form');
  const fields = byId('dialog-fields');
  const error = byId('dialog-error');
  const submit = byId<HTMLButtonElement>('apply-dialog');
  for (const [id, key] of [['dialog-title', title], ['dialog-help', help]] as const) {
    const element = byId(id);
    element.textContent = t(key);
    element.dataset.i18n = key;
  }
  error.hidden = true;
  fields.replaceChildren();
  const save = setup(fields);
  const close = () => { if (!submit.disabled) dialog.close(); };
  byId('cancel-dialog').onclick = close;
  byId('close-dialog').onclick = close;
  dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    try {
      await save();
      dialog.close();
    } catch (problem) {
      error.textContent = problem instanceof Error ? problem.message : t('retry');
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  };
  dialog.showModal();
  fields.querySelector<HTMLElement>('input,textarea')?.focus();
}

export function signatureDialog(save: (image: string, ratio: number) => void) {
  showDialog({ title: 'signature', help: 'signatureHelp', setup: container => {
    const canvas = document.createElement('canvas');
    canvas.width = 780;
    canvas.height = 270;
    canvas.className = 'signature-pad';
    canvas.setAttribute('aria-label', t('signatureCanvas'));
    canvas.dataset.i18nLabel = 'signatureCanvas';
    const ctx = canvas.getContext('2d')!;
    ctx.strokeStyle = '#193f64';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    let previous: Point | undefined;
    let pointer: number | undefined;
    let bounds = [canvas.width, canvas.height, 0, 0];
    const record = (event: PointerEvent): Point => {
      const rect = canvas.getBoundingClientRect();
      const point: Point = [(event.clientX - rect.left) * canvas.width / rect.width, (event.clientY - rect.top) * canvas.height / rect.height];
      bounds = [Math.min(bounds[0], point[0]), Math.min(bounds[1], point[1]), Math.max(bounds[2], point[0]), Math.max(bounds[3], point[1])];
      return point;
    };
    canvas.onpointerdown = event => {
      if (event.button !== 0 || pointer !== undefined) return;
      pointer = event.pointerId;
      previous = record(event);
      canvas.setPointerCapture(pointer);
    };
    canvas.onpointermove = event => {
      if (!previous || event.pointerId !== pointer) return;
      const next = record(event);
      ctx.beginPath();
      ctx.moveTo(...previous);
      ctx.lineTo(...next);
      ctx.stroke();
      previous = next;
    };
    canvas.onlostpointercapture = () => { previous = undefined; pointer = undefined; };
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.textContent = t('clear');
    clear.dataset.i18n = 'clear';
    clear.className = 'button';
    clear.onclick = () => { ctx.clearRect(0, 0, canvas.width, canvas.height); bounds = [canvas.width, canvas.height, 0, 0]; };
    container.append(canvas, clear);
    return () => {
      const [left, top, right, bottom] = bounds;
      if (right - left < 4 || bottom - top < 4) throw new Error(t('emptySignature'));
      const crop = document.createElement('canvas');
      crop.width = Math.ceil(right - left + 16);
      crop.height = Math.ceil(bottom - top + 16);
      crop.getContext('2d')!.drawImage(canvas, 8 - left, 8 - top);
      save(crop.toDataURL('image/png'), crop.width / crop.height);
    };
  } });
}
