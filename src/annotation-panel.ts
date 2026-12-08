import { t } from './i18n';
import { isAnnotation, offset, type Annotation, type Mark } from './model';
import type { View } from './pdf';

export function orderedAnnotations(marks: Mark[]) {
  return marks.filter(isAnnotation).sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
}

export function commentSummary(mark: Annotation) {
  return (mark.comment.trim() || ('quote' in mark ? mark.quote : t('noCommentText'))).replace(/\s+/g, ' ');
}

export function annotationList(marks: Annotation[], current: string | undefined, select: (mark: Annotation) => void) {
  const section = document.createElement('section');
  section.className = 'annotation-list';
  section.setAttribute('aria-label', t('currentAnnotations'));
  const heading = document.createElement('h3');
  heading.textContent = t('pageAnnotations') + (marks.length ? ` · ${marks.length}` : '');
  section.append(heading);
  if (!marks.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = t('noEditableAnnotations');
    section.append(empty);
    return section;
  }
  for (const mark of marks) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'annotation-row';
    row.dataset.annotationId = mark.id;
    row.setAttribute('aria-pressed', String(mark.id === current));
    const number = document.createElement('span');
    number.className = 'annotation-number';
    number.textContent = `#${mark.number}`;
    number.style.setProperty('--annotation-color', mark.color);
    const kind = document.createElement('span');
    kind.textContent = 'quote' in mark ? t('textType') : t(mark.kind);
    const summary = document.createElement('span');
    summary.className = 'annotation-summary';
    summary.textContent = commentSummary(mark);
    row.append(number, kind, summary);
    row.onclick = () => select(mark);
    section.append(row);
  }
  return section;
}

export function drawAnnotationBadges(
  layer: HTMLElement, view: View, zoom: number, marks: Annotation[], select: (mark: Annotation) => void,
) {
  const pageWidth = view.width * zoom;
  const pageHeight = view.height * zoom;
  const height = 21;
  const placed: { left: number; top: number; width: number }[] = [];
  layer.replaceChildren();
  for (const mark of marks) {
    const anchors = 'quads' in mark ? mark.quads[0] : [
      'width' in mark ? offset(mark.x, mark.y, mark.angle, mark.width, 0) : [mark.x, mark.y] as const,
    ];
    const points = anchors.map(point => view.convertToViewportPoint(...point));
    const x = Math.max(...points.map(point => point[0])) * zoom;
    const y = Math.min(...points.map(point => point[1])) * zoom;
    const label = `#${mark.number}`;
    const width = Math.min(pageWidth - 4, Math.max(26, 12 + label.length * 7));
    const left = Math.max(2, Math.min(pageWidth - width - 2, x + (mark.kind === 'note' ? 10 : 5)));
    const anchor = Math.max(2, Math.min(pageHeight - height - 2, y - height / 2));
    const available = (top: number) => top >= 2 && top + height <= pageHeight - 2 &&
      placed.every(box => box.left + box.width + 2 <= left || left + width + 2 <= box.left ||
        box.top + height + 2 <= top || top + height + 2 <= box.top);
    let top = anchor;
    for (let delta = 0; delta <= pageHeight; delta += height + 3) {
      const near = [anchor + delta, anchor - delta].find(available);
      if (near === undefined) continue;
      top = near;
      break;
    }
    placed.push({ left, top, width });
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'annotation-badge';
    button.dataset.badgeFor = mark.id;
    button.textContent = label;
    button.setAttribute('aria-label', t('annotationNumber', { number: label }));
    button.style.setProperty('--annotation-color', mark.color);
    button.style.left = left + 'px';
    button.style.top = top + 'px';
    button.style.width = width + 'px';
    button.onpointerdown = event => event.preventDefault();
    button.onclick = () => select(mark);
    layer.append(button);
  }
}
