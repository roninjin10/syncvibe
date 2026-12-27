export interface Diagnostic {
  line: number;
  code: string;
  message: string;
}
export interface Span {
  line: number;
  column: number;
  length: number;
}
export interface Segment {
  source: Span;
  lowered: Span;
}
export function lower(input: {
  readonly fileName?: string;
  readonly source: string;
}): {
  code: string;
  diagnostics: Diagnostic[];
  segments: Segment[];
};
