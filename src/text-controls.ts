import { t } from './i18n';
const sizes = [6, 7, 8, 9, 10, 10.5, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 26, 28, 32, 36, 42, 48, 54, 60, 72, 80, 96, 120, 144];
const theme = ['#ffffff', '#172523', '#eef1ec', '#274658', '#28765d', '#2d72b4', '#df8546', '#b94863', '#8563a6', '#cca431'];
const standard = ['#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0'];
let recent: string[] = [];
let active: { trigger: HTMLButtonElement; popup: HTMLElement; listeners: AbortController } | undefined;
const fontHistoryKey = 'hump-pdf.recent-fonts';
const recentFontLimit = 6;
let recentFonts = readRecentFonts();

export type FontChoice<T extends string> = {
  value: T;
  label: string;
  group?: string;
  aliases?: string;
  preview?: { text: string; family: string };
};

function readRecentFonts(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(fontHistoryKey) ?? '[]');
    if (Array.isArray(saved)) {
      const valid = saved.filter((font): font is string => typeof font === 'string');
      return [...new Set(valid)].slice(0, recentFontLimit);
    }
  } catch {
    // The picker still works when browser storage is unavailable.
  }
  return [];
}

function rememberFont(value: string) {
  recentFonts = [value, ...recentFonts.filter(font => font !== value)].slice(0, recentFontLimit);
  try {
    localStorage.setItem(fontHistoryKey, JSON.stringify(recentFonts));
  } catch {
    // Keep the session's recent fonts in memory.
  }
}

function controlButton(label: string, className: string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('aria-label', label);
  return button;
}

function chevron() {
  const glyph = document.createElement('i');
  glyph.className = 'icon icon-chevron-down';
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

function property(parent: HTMLElement, label: string, control: HTMLElement) {
  const row = document.createElement('div');
  row.className = 'typography-row';
  const title = document.createElement('span');
  title.textContent = label;
  row.append(title, control);
  parent.append(row);
}

function closePopup(focus = false) {
  if (!active) return;
  const { trigger, popup, listeners } = active;
  active = undefined;
  listeners.abort();
  trigger.setAttribute('aria-expanded', 'false');
  trigger.removeAttribute('aria-controls');
  popup.remove();
  if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
}

function openPopup(trigger: HTMLButtonElement, popup: HTMLElement, initial?: HTMLElement) {
  closePopup();
  const listeners = new AbortController();
  const { signal } = listeners;
  popup.id = 'typography-popup';
  trigger.setAttribute('aria-controls', popup.id);
  trigger.setAttribute('aria-expanded', 'true');
  active = { trigger, popup, listeners };
  document.body.append(popup);

  const place = () => {
    if (!trigger.isConnected) {
      closePopup();
      return;
    }
    const anchor = trigger.getBoundingClientRect();
    const { width, height } = popup.getBoundingClientRect();
    const below = anchor.bottom + 6;
    const top = height <= innerHeight - below - 8 ? below : anchor.top - height - 6;
    popup.style.left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + 'px';
    popup.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
  };
  place();
  document.addEventListener('pointerdown', event => {
    const path = event.composedPath();
    if (!path.includes(popup) && !path.includes(trigger)) closePopup();
  }, { capture: true, signal });
  document.addEventListener('focusin', event => {
    const target = event.target as Node;
    if (!popup.contains(target) && !trigger.contains(target)) closePopup();
  }, { signal });
  window.addEventListener('resize', place, { signal });
  window.addEventListener('scroll', event => {
    if (!(event.target instanceof Node) || !popup.contains(event.target)) place();
  }, { capture: true, signal });
  popup.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      closePopup(true);
    }
  });
  const observer = new ResizeObserver(place);
  observer.observe(popup);
  observer.observe(trigger);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  initial?.focus({ preventScroll: true });
}

function popupTrigger(label: string, type: 'listbox' | 'dialog') {
  const trigger = controlButton(label, 'format-trigger');
  trigger.setAttribute('aria-haspopup', type);
  trigger.setAttribute('aria-expanded', 'false');
  return trigger;
}

export function fontFamilyControl<T extends string>(parent: HTMLElement, choices: FontChoice<T>[], initial: T, change: (value: T) => void) {
  const row = document.createElement('div');
  row.className = 'typography-row font-family-row';
  const title = document.createElement('span');
  title.textContent = t('font');
  const valueLabel = document.createElement('span');
  valueLabel.id = 'current-font-name';
  valueLabel.className = 'font-family-name';
  const trigger = popupTrigger(t('font'), 'dialog');
  trigger.classList.add('font-family-control');
  trigger.setAttribute('aria-describedby', valueLabel.id);
  trigger.append(valueLabel, chevron());
  row.append(title, trigger);
  parent.append(row);
  let value = initial;
  const setValue = (next: T, remember = false) => {
    const choice = choices.find(font => font.value === next);
    if (!choice) return;
    value = next;
    valueLabel.textContent = choice.label;
    trigger.title = choice.label;
    if (remember && choice.preview) rememberFont(next);
  };
  setValue(initial);

  function showFonts() {
    if (active?.trigger === trigger) {
      closePopup(true);
      return;
    }
    const popup = document.createElement('div');
    popup.className = 'typography-popup font-family-popup';
    popup.role = 'dialog';
    popup.setAttribute('aria-label', t('chooseFont'));
    const searchField = document.createElement('div');
    searchField.className = 'font-search-field';
    const icon = document.createElement('i');
    icon.className = 'icon icon-search';
    icon.setAttribute('aria-hidden', 'true');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = t('fontSearch');
    search.autocomplete = 'off';
    search.setAttribute('aria-label', t('fontSearch'));
    search.role = 'combobox';
    search.setAttribute('aria-autocomplete', 'list');
    search.setAttribute('aria-expanded', 'true');
    const list = document.createElement('div');
    list.id = 'font-family-options';
    list.className = 'font-family-options';
    list.role = 'listbox';
    list.setAttribute('aria-label', t('fontList'));
    search.setAttribute('aria-controls', list.id);
    searchField.append(icon, search);
    popup.append(searchField, list);

    const normalize = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[\s_-]+/gu, '');
    let rows: HTMLButtonElement[] = [];
    let highlighted = -1;
    const pick = (choice: FontChoice<T>) => {
      closePopup(true);
      if (value === choice.value) return;
      setValue(choice.value);
      change(choice.value);
    };
    const render = () => {
      const query = normalize(search.value);
      const groups = new Map<string, FontChoice<T>[]>();
      const recentChoices = recentFonts.flatMap(id => choices.filter(choice => choice.value === id));
      for (const choice of choices) {
        if (query && ![choice.label, choice.value, choice.aliases ?? ''].some(text => normalize(text).includes(query))) continue;
        const group = choice.group ?? t('font');
        if (!query && choice.preview && recentChoices.length && !groups.has(t('recent'))) groups.set(t('recent'), recentChoices);
        const items = groups.get(group) ?? [];
        items.push(choice);
        groups.set(group, items);
      }
      rows = [];
      highlighted = -1;
      search.removeAttribute('aria-activedescendant');
      list.replaceChildren();
      let selectedShown = false;
      for (const [name, items] of groups) {
        const group = document.createElement('div');
        group.className = 'font-family-group';
        group.role = 'group';
        group.setAttribute('aria-label', name);
        const heading = document.createElement('div');
        heading.className = 'font-family-heading';
        heading.textContent = name;
        group.append(heading);
        for (const choice of items) {
          const option = controlButton(choice.label, 'font-family-option');
          option.role = 'option';
          option.id = `font-family-option-${rows.length}`;
          option.tabIndex = -1;
          const current = choice.value === value;
          option.setAttribute('aria-selected', String(current && !selectedShown));
          option.dataset.current = String(current);
          selectedShown ||= current;
          const nameLabel = document.createElement('span');
          nameLabel.className = 'font-family-name';
          nameLabel.textContent = choice.label;
          const preview = document.createElement('span');
          preview.className = 'font-family-preview';
          preview.setAttribute('aria-hidden', 'true');
          if (choice.preview) {
            preview.textContent = choice.preview.text;
            preview.style.fontFamily = choice.preview.family;
          }
          const check = document.createElement('i');
          check.className = 'icon icon-check';
          check.setAttribute('aria-hidden', 'true');
          option.append(nameLabel, preview, check);
          option.onclick = () => pick(choice);
          rows.push(option);
          group.append(option);
        }
        list.append(group);
      }
      if (!rows.length) {
        const empty = document.createElement('p');
        empty.className = 'font-search-empty';
        empty.role = 'status';
        empty.textContent = t('noFonts');
        list.append(empty);
      }
      list.scrollTop = 0;
    };
    search.oninput = render;
    search.onkeydown = event => {
      if (event.isComposing || !rows.length) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (highlighted >= 0 || search.value.trim()) rows[Math.max(0, highlighted)].click();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      rows[highlighted]?.removeAttribute('data-highlighted');
      const previous = highlighted < 0 && event.key === 'ArrowUp' ? rows.length : highlighted;
      highlighted = Math.max(0, Math.min(rows.length - 1, previous + (event.key === 'ArrowDown' ? 1 : -1)));
      const selected = rows[highlighted];
      selected.dataset.highlighted = 'true';
      search.setAttribute('aria-activedescendant', selected.id);
      selected.scrollIntoView({ block: 'nearest' });
    };
    render();
    openPopup(trigger, popup, search);
  }
  trigger.onclick = showFonts;
  trigger.onkeydown = event => {
    if (event.key === 'ArrowDown' && active?.trigger !== trigger) {
      event.preventDefault();
      showFonts();
    }
  };
  return { get value() { return value; }, setValue };
}

export function textSizeControl(parent: HTMLElement, initial: number, change: (value: number) => void, min: number, max = Infinity) {
  const field = document.createElement('div');
  field.className = 'font-size-control';
  const input = document.createElement('input');
  input.type = 'number';
  input.step = 'any';
  input.min = String(min);
  if (Number.isFinite(max)) input.max = String(max);
  input.setAttribute('aria-label', t('fontSize'));
  let value = initial;
  input.value = String(initial);
  const commit = (candidate: number) => {
    if (!Number.isFinite(candidate) || candidate < min || candidate > max || candidate === value) {
      input.value = String(value);
      return;
    }
    value = candidate;
    input.value = String(candidate);
    change(candidate);
  };
  input.onchange = () => commit(input.valueAsNumber);
  const trigger = popupTrigger(t('chooseSize'), 'listbox');
  trigger.title = t('chooseSize');
  trigger.append(chevron());
  field.append(input, trigger);
  property(parent, t('fontSize'), field);

  function showSizes() {
    if (active?.trigger === trigger) {
      closePopup(true);
      return;
    }
    input.value = String(value);
    const popup = document.createElement('div');
    popup.className = 'typography-popup size-popup';
    popup.setAttribute('role', 'listbox');
    popup.setAttribute('aria-label', t('sizeList'));
    const options = sizes.filter(size => size >= min && size <= max).map(size => {
      const option = controlButton(t('fontSizeOption', { size }), 'size-option');
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(value === size));
      option.tabIndex = -1;
      option.textContent = String(size);
      option.onclick = () => {
        closePopup(true);
        commit(size);
      };
      popup.append(option);
      return option;
    });
    const initialIndex = Math.max(0, options.findIndex(option => option.getAttribute('aria-selected') === 'true'));
    popup.onkeydown = event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const current = options.findIndex(option => option === document.activeElement);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
        : Math.min(options.length - 1, Math.max(0, current + (event.key === 'ArrowDown' ? 1 : -1)));
      options[index]?.focus();
    };
    openPopup(trigger, popup, options[initialIndex]);
    options[initialIndex]?.scrollIntoView({ block: 'nearest' });
  }

  trigger.onpointerdown = () => { input.value = String(value); };
  trigger.onclick = showSizes;
  input.onkeydown = event => {
    if (event.key === 'Enter') input.blur();
    if (event.altKey && event.key === 'ArrowDown') {
      event.preventDefault();
      showSizes();
    }
  };
}

function tint(hex: string, strength: number) {
  const target = strength < 0 ? 0 : 255;
  return '#' + [1, 3, 5].map(index => {
    const channel = parseInt(hex.slice(index, index + 2), 16);
    return Math.round(channel + (target - channel) * Math.abs(strength)).toString(16).padStart(2, '0');
  }).join('');
}

const themeShades = [0, .82, .64, .4, -.25, -.48].flatMap((strength, row) =>
  theme.map((hex, column) => tint(hex, column === 0 ? -(row * .1) : strength)));

function colorSample(hex: string) {
  const sample = document.createElement('span');
  sample.className = 'font-color-sample';
  sample.style.setProperty('--sample', hex);
  return sample;
}

function appendSwatches(popup: HTMLElement, title: string, colors: string[], current: string, commit: (hex: string) => void) {
  const group = document.createElement('div');
  group.className = 'palette-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', title);
  const heading = document.createElement('div');
  heading.className = 'palette-heading';
  heading.textContent = title;
  const grid = document.createElement('div');
  grid.className = 'palette-grid';
  const options = colors.map(hex => {
    const option = controlButton(hex.toUpperCase(), 'palette-swatch');
    option.style.setProperty('--sample', hex);
    option.setAttribute('aria-pressed', String(hex === current));
    option.title = hex.toUpperCase();
    option.tabIndex = -1;
    option.onclick = () => commit(hex);
    grid.append(option);
    return option;
  });
  const selected = options.find(option => option.getAttribute('aria-pressed') === 'true') ?? options[0];
  if (selected) selected.tabIndex = 0;
  grid.onkeydown = event => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 10, ArrowUp: -10 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const index = options.findIndex(option => option === document.activeElement);
    const next = Math.min(options.length - 1, Math.max(0, index + step));
    options.forEach((option, position) => { option.tabIndex = position === next ? 0 : -1; });
    options[next]?.focus();
  };
  group.append(heading, grid);
  popup.append(group);
}

export function textColorControl(parent: HTMLElement, initial: string, change: (hex: string) => void, title = t('color')) {
  const trigger = popupTrigger(title, 'dialog');
  trigger.classList.add('font-color-control');
  trigger.title = title === t('color') ? t('textColor') : title;
  const sample = colorSample(initial);
  const label = document.createElement('span');
  label.className = 'font-color-code';
  label.textContent = initial.toUpperCase();
  trigger.append(sample, label, chevron());
  property(parent, title, trigger);

  let value = initial;
  function commit(hex: string) {
    closePopup(true);
    if (value === hex) return;
    value = hex;
    recent = [hex, ...recent.filter(color => color !== hex)].slice(0, 10);
    sample.style.setProperty('--sample', hex);
    label.textContent = hex.toUpperCase();
    change(hex);
  }

  trigger.onclick = () => {
    if (active?.trigger === trigger) {
      closePopup(true);
      return;
    }
    const popup = document.createElement('div');
    popup.className = 'typography-popup font-palette';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', trigger.title);
    const automatic = controlButton(t('autoBlack'), 'palette-action');
    automatic.append(colorSample('#000000'), t('autoBlack'));
    automatic.onclick = () => commit('#000000');
    popup.append(automatic);
    appendSwatches(popup, t('themeColors'), themeShades, value, commit);
    appendSwatches(popup, t('standardColors'), standard, value, commit);
    if (recent.length) appendSwatches(popup, t('recent'), recent, value, commit);

    const more = controlButton(t('customColor'), 'palette-action custom-color-trigger');
    more.textContent = t('moreColors');
    more.setAttribute('aria-expanded', 'false');
    popup.append(more);
    const custom = document.createElement('form');
    custom.className = 'palette-custom';
    custom.hidden = true;
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.setAttribute('aria-label', t('colorPicker'));
    picker.value = value;
    const hex = document.createElement('input');
    hex.type = 'text';
    hex.setAttribute('aria-label', t('hexColor'));
    hex.pattern = '#?[0-9A-Fa-f]{6}';
    hex.required = true;
    hex.maxLength = 7;
    hex.value = value.toUpperCase();
    const apply = document.createElement('button');
    apply.type = 'submit';
    apply.textContent = t('apply');
    apply.className = 'button primary';
    picker.oninput = () => { hex.value = picker.value.toUpperCase(); };
    hex.oninput = () => {
      if (hex.checkValidity()) picker.value = '#' + hex.value.replace(/^#/, '');
    };
    more.onclick = () => {
      custom.hidden = !custom.hidden;
      more.setAttribute('aria-expanded', String(!custom.hidden));
      if (!custom.hidden) {
        hex.focus();
        hex.select();
      }
    };
    custom.onsubmit = event => {
      event.preventDefault();
      commit('#' + hex.value.replace(/^#/, '').toLowerCase());
    };
    custom.append(picker, hex, apply);
    popup.append(custom);
    openPopup(trigger, popup, automatic);
  };
}
