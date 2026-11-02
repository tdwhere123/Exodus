import type { ToolMetadata } from "./types.js";

/** Mutable tool catalog — registration ≠ admission. */
export type ToolCatalog = {
  register(meta: ToolMetadata): void;
  get(name: string): ToolMetadata | undefined;
  list(): readonly ToolMetadata[];
};

export function createToolCatalog(
  initial: readonly ToolMetadata[] = [],
): ToolCatalog {
  const byName = new Map<string, ToolMetadata>();
  for (const m of initial) byName.set(m.name, m);
  return {
    register(meta) {
      byName.set(meta.name, meta);
    },
    get(name) {
      return byName.get(name);
    },
    list() {
      return [...byName.values()];
    },
  };
}
