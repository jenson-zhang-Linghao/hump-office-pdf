import { offset, type Mark, type Point } from './model';

export type SizedMark = Extract<Mark, { width: number }>;

export const resizeDirections = {
  nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0],
  se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0],
} as const;
export type ResizeHandle = keyof typeof resizeDirections;
export type ObjectHandle = ResizeHandle | 'rotate';

export function normalizeAngle(angle: number) {
  return (angle % 360 + 360) % 360;
}

export function markCenter(mark: SizedMark) {
  return offset(mark.x, mark.y, mark.angle, mark.width / 2, mark.height / 2);
}

export function rotateMark(mark: SizedMark, angle: number): SizedMark {
  const normalized = normalizeAngle(angle);
  if (normalized === normalizeAngle(mark.angle)) return mark;
  const [x, y] = offset(...markCenter(mark), normalized, -mark.width / 2, -mark.height / 2);
  return { ...mark, x, y, angle: normalized };
}

export function resizeMark(mark: SizedMark, handle: ResizeHandle, delta: Point, lockRatio: boolean): SizedMark {
  const [sideX, sideY] = resizeDirections[handle];
  const radians = mark.angle * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = delta[0] * cos + delta[1] * sin;
  const dy = delta[0] * sin - delta[1] * cos;
  const minWidth = Math.min(4, mark.width);
  const minHeight = Math.min(4, mark.height);
  let width = mark.width + sideX * dx;
  let height = mark.height + sideY * dy;
  if (lockRatio) {
    // With a corner handle, follow the pointer's projection onto the original aspect ratio.
    const factor = sideX && sideY ? (width * mark.width + height * mark.height) / (mark.width ** 2 + mark.height ** 2)
      : sideX ? width / mark.width : height / mark.height;
    const scale = Math.max(factor, minWidth / mark.width, minHeight / mark.height);
    width = mark.width * scale;
    height = mark.height * scale;
  } else {
    width = Math.max(width, minWidth);
    height = Math.max(height, minHeight);
  }
  if (width === mark.width && height === mark.height) return mark;
  const anchorX = (mark.width - width) * (1 - sideX) / 2;
  const anchorY = (mark.height - height) * (1 - sideY) / 2;
  const [x, y] = offset(mark.x, mark.y, mark.angle, anchorX, anchorY);
  return { ...mark, x, y, width, height };
}

export function dragRotation(mark: SizedMark, start: Point, end: Point, snap: boolean): SizedMark {
  const [x, y] = markCenter(mark);
  if (Math.hypot(end[0] - x, end[1] - y) < 0.01) return mark;
  const startAngle = Math.atan2(start[1] - y, start[0] - x);
  const endAngle = Math.atan2(end[1] - y, end[0] - x);
  const angle = mark.angle + (endAngle - startAngle) * 180 / Math.PI;
  return rotateMark(mark, snap ? Math.round(angle / 15) * 15 : angle);
}
