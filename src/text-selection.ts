import type { HighlightQuad, Point } from './model';
import type { View } from './pdf';

export function selectedTextRange(layer: HTMLElement): Range | undefined {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!layer.contains(range.commonAncestorContainer) || !range.toString().trim()) return;
  return range;
}

export function selectionQuads(range: Range, frame: HTMLElement, view: View): HighlightQuad[] {
  const page = frame.getBoundingClientRect();
  const scale = page.width / view.width;
  const pdfPoint = (x: number, y: number) => view.convertToPdfPoint((x - page.left) / scale, (y - page.top) / scale) as Point;
  const part = document.createRange();
  const root = range.commonAncestorContainer;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const quads: HighlightQuad[] = [];
  // Measure just the selected characters, without the duplicate boxes of fully selected spans.
  for (let node = root instanceof Text ? root : walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node) || !node.parentElement) continue;
    const line = node.parentElement.getBoundingClientRect();
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    for (const box of part.getClientRects()) {
      const left = Math.max(box.left, line.left, page.left);
      const right = Math.min(box.right, line.right, page.right);
      const top = Math.max(box.top, line.top, page.top);
      const bottom = Math.min(box.bottom, line.bottom, page.bottom);
      if (right - left < 0.5 || bottom - top < 0.5) continue;
      quads.push([pdfPoint(left, top), pdfPoint(right, top), pdfPoint(left, bottom), pdfPoint(right, bottom)]);
    }
  }
  return quads;
}
