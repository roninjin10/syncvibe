import type { Store } from "./runtime.js";
export function sqlite(path: string, key: string): Store & { close(): void };
