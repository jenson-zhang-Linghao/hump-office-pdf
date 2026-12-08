import type { TextFont } from './text-fonts';

export type Point = [number, number];
export type HighlightQuad = [Point, Point, Point, Point];
export type Value = string | string[] | boolean;
export type Page = { id: string; source: number; turn: number };
type MarkBase = {
  id: string;
  page: string;
  x: number;
  y: number;
  angle: number;
  color: string;
};
export type Annotation = MarkBase & { comment: string; number?: number } & (
  | { kind: 'highlight'; width: number; height: number }
  | { kind: 'highlight'; quads: HighlightQuad[]; quote: string }
  | { kind: 'ink'; points: Point[] }
  | { kind: 'note' }
);
export type AnnotationKind = Annotation['kind'];
export type OriginalImage = MarkBase & {
  kind: 'original-image';
  target: { source: number; stream: number; draw: number; name: string };
  width: number;
  height: number;
  data?: string;
  deleted?: boolean;
};
export type Mark = Annotation | OriginalImage | MarkBase & (
  | { kind: 'text'; text: string; size: number; font?: TextFont }
  | { kind: 'rect'; width: number; height: number }
  | { kind: 'image'; data: string; width: number; height: number }
);
export function isImageMark(mark: Mark | undefined): mark is Extract<Mark, { kind: 'image' | 'original-image' }> {
  return mark?.kind === 'image' || mark?.kind === 'original-image';
}
export function isAnnotationKind(kind: string): kind is AnnotationKind {
  return kind === 'highlight' || kind === 'ink' || kind === 'note';
}
export function isAnnotation(mark: Mark | undefined): mark is Annotation {
  return Boolean(mark && isAnnotationKind(mark.kind));
}
export type OriginalText = {
  source: number;
  stream: number;
  show: number;
  before: string;
  characters: string;
  fontName: string;
  size: number;
  color?: string;
  canFormat: boolean;
};
export type Replacement = {
  target: OriginalText;
  after: string;
  font?: Exclude<TextFont, 'auto'>;
  size?: number;
  color?: string;
};
export type State = {
  pages: Page[];
  marks: Mark[];
  values: Record<string, Value>;
  replacements: Replacement[];
};

export class Editor {
  readonly past: State[] = [];
  readonly future: State[] = [];
  saved: State;

  constructor(public state: State, public annotationSequence = 0) {
    this.saved = state;
  }

  change(patch: Partial<State>) {
    this.past.push(this.state);
    if (this.past.length > 80) this.past.shift();
    this.future.length = 0;
    this.state = { ...this.state, ...patch };
  }

  undo() {
    const previous = this.past.pop();
    if (!previous) return;
    this.future.push(this.state);
    this.state = previous;
  }

  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.state);
    this.state = next;
  }
}

export function offset(x: number, y: number, angle: number, right: number, down: number): Point {
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [x + right * cos + down * sin, y + right * sin - down * cos];
}

export function colorComponents(hex: string): [number, number, number] {
  return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255) as [number, number, number];
}
