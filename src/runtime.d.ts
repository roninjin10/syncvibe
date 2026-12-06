import type { Stream } from "effect";
export interface Packet<
  O = { readonly _tag: string; readonly value: unknown },
> {
  readonly ts: number;
  readonly counter: number;
  readonly nodeId: string;
  readonly seen: readonly string[];
  readonly op: O;
}
export interface Store {
  load(): Packet[];
  append(batch: readonly Packet[]): void;
}
export interface Options {
  clock?: () => number;
  store?: Store;
  validate?: (p: unknown) => boolean;
}
export interface Replica<S, O extends Packet["op"]> {
  apply(op: O): Packet<O>;
  receive(batch: readonly Packet<O>[]): void;
  reject(packet: Packet<O>): Packet<O>;
  history(): Packet<O>[];
  read(): S;
  changes(): Stream.Stream<S>;
  subscribe(f: (value: S) => void): () => void;
}
export function replica<S, O extends Packet["op"]>(
  spec: Record<string, string>,
  nodeId: string,
  options?: Options,
): Replica<S, O>;
export function dot(packet: Packet): string;
export function merge<P extends Packet>(a: readonly P[], b: readonly P[]): P[];
export const kinds: Record<string, string[]>;
