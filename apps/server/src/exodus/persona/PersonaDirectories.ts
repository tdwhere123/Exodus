// @effect-diagnostics-next-line nodeBuiltinImport:off -- Directory descriptors keep traversal pinned.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node exposes no-follow directory opens.
import * as NodeFSP from "node:fs/promises";
import * as Schema from "effect/Schema";

import type { PersonaFileContext } from "./PersonaFiles.ts";

export const hasCode = (error: unknown, code: string) =>
  typeof error === "object" && error !== null && "code" in error && error.code === code;

export class UnsafePersonaPath extends Schema.TaggedError<
  UnsafePersonaPath,
  { readonly brand: unique symbol }
>()("UnsafePersonaPath", {}) {}

const isUnsafePersonaPath = Schema.is(UnsafePersonaPath);

export const isUnsafePath = (cause: unknown) =>
  isUnsafePersonaPath(cause) || hasCode(cause, "ELOOP") || hasCode(cause, "ENOTDIR");

export async function withPinnedDirectory<T>(
  directory: string,
  create: boolean,
  use: (pinned: string) => Promise<T>,
): Promise<T> {
  if (create) {
    await NodeFSP.mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
      if (!hasCode(error, "EEXIST")) throw error;
    });
  }
  const handle = await NodeFSP.open(
    directory,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | NodeFS.constants.O_NOFOLLOW,
  );
  try {
    // Node lacks the *at APIs. procfs resolves the already open directory descriptor.
    return await use(`/proc/self/fd/${handle.fd}`);
  } finally {
    await handle.close();
  }
}

export async function withinPersonaDirectories<T>(
  files: PersonaFileContext,
  platform: string,
  children: ReadonlyArray<string>,
  create: boolean,
  use: (directory: string) => Promise<T>,
): Promise<T> {
  if (platform !== "linux") {
    throw new Error("Persona storage requires Linux descriptor-relative filesystem access.");
  }
  const { path, root } = files;
  const absolute = path.resolve(root);
  const anchor = path.parse(absolute).root;
  const segments = [...absolute.slice(anchor.length).split(path.sep), ...children];
  const descend = async (parent: string, index: number): Promise<T> => {
    const child = segments[index];
    return child === undefined
      ? use(parent)
      : withPinnedDirectory(path.join(parent, child), create, (pinned) =>
          descend(pinned, index + 1),
        );
  };
  return withPinnedDirectory(anchor, false, (pinned) => descend(pinned, 0));
}
