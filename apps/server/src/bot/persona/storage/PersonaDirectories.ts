// @effect-diagnostics-next-line nodeBuiltinImport:off -- Directory descriptors keep traversal pinned on Linux.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node exposes no-follow directory opens on Linux.
import * as NodeFSP from "node:fs/promises";

import {
  assertSingleChildName,
  hasCode,
  UnsafePersonaPath,
  type PersonaDirectoryEntry,
  type PersonaFileContext,
  type PersonaFileIdentity,
  type PersonaStagedRollbackExpectation,
  type PinnedPersonaDirectory,
} from "./PersonaFiles.ts";
import { withinDarwinPersonaDirectories } from "./PersonaDarwinDirectories.ts";
import { withinWindowsPersonaDirectories } from "./PersonaWindowsDirectories.ts";

async function readLinuxRegularFile(target: string, maxBytes: number) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
  const file = await NodeFSP.open(target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new UnsafePersonaPath();
    if (info.size > maxBytes) return undefined;
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) return buffer.subarray(0, offset);
      offset += bytesRead;
    }
    return undefined;
  } finally {
    await file.close();
  }
}

class LinuxPinnedDirectory implements PinnedPersonaDirectory {
  readonly pinnedPath: string;
  private readonly path: PersonaFileContext["path"];

  constructor(pinnedPath: string, path: PersonaFileContext["path"]) {
    this.pinnedPath = pinnedPath;
    this.path = path;
  }

  withChildDirectory<T>(
    name: string,
    create: boolean,
    use: (directory: PinnedPersonaDirectory) => Promise<T>,
  ): Promise<T> {
    assertSingleChildName(name);
    return withLinuxPinnedDirectory(this.path.join(this.pinnedPath, name), create, this.path, use);
  }

  readRegularFile(name: string, maxBytes: number): Promise<Uint8Array | undefined> {
    assertSingleChildName(name);
    return readLinuxRegularFile(this.path.join(this.pinnedPath, name), maxBytes);
  }

  async writeExclusiveFile(name: string, content: Uint8Array): Promise<void> {
    assertSingleChildName(name);
    const staging = this.path.join(this.pinnedPath, name);
    const file = await NodeFSP.open(staging, "wx", 0o600);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  async hardLinkTo(
    sourceName: string,
    destination: PinnedPersonaDirectory,
    targetName: string,
  ): Promise<PersonaFileIdentity> {
    assertSingleChildName(sourceName);
    assertSingleChildName(targetName);
    if (!(destination instanceof LinuxPinnedDirectory)) {
      throw new Error("Linux persona hard links require a Linux pinned destination.");
    }
    const source = this.path.join(this.pinnedPath, sourceName);
    const target = destination.path.join(destination.pinnedPath, targetName);
    const info = await NodeFSP.lstat(source, { bigint: true });
    if (!info.isFile()) throw new UnsafePersonaPath();
    await NodeFSP.link(source, target);
    return { dev: info.dev, ino: info.ino };
  }

  unlinkChild(name: string): Promise<void> {
    assertSingleChildName(name);
    return NodeFSP.unlink(this.path.join(this.pinnedPath, name));
  }

  async unlinkIfUnreferencedStaged(
    name: string,
    expected: PersonaStagedRollbackExpectation,
  ): Promise<void> {
    assertSingleChildName(name);
    const target = this.path.join(this.pinnedPath, name);
    if (
      !expected.matchesDigest(
        await readLinuxRegularFile(target, expected.maxBytes),
        expected.digest,
      )
    ) {
      return;
    }
    const info = await NodeFSP.lstat(target, { bigint: true });
    // The target and the private staging file must still be the only two names.
    if (
      info.isFile() &&
      info.dev === expected.dev &&
      info.ino === expected.ino &&
      info.nlink === 2n
    ) {
      await NodeFSP.unlink(target);
    }
  }

  async listEntries(): Promise<ReadonlyArray<PersonaDirectoryEntry>> {
    const entries = await NodeFSP.readdir(this.pinnedPath, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isRealDirectory: entry.isDirectory(),
    }));
  }
}

async function withLinuxPinnedDirectory<T>(
  directory: string,
  create: boolean,
  path: PersonaFileContext["path"],
  use: (pinned: PinnedPersonaDirectory) => Promise<T>,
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
    return await use(new LinuxPinnedDirectory(`/proc/self/fd/${handle.fd}`, path));
  } finally {
    await handle.close();
  }
}

async function withinLinuxPersonaDirectories<T>(
  files: PersonaFileContext,
  children: ReadonlyArray<string>,
  create: boolean,
  use: (directory: PinnedPersonaDirectory) => Promise<T>,
): Promise<T> {
  const { path, root } = files;
  const absolute = path.resolve(root);
  const anchor = path.parse(absolute).root;
  const remainder = absolute.slice(anchor.length);
  const rootSegments = remainder.length === 0 ? [] : remainder.split(path.sep);
  const segments = [...rootSegments, ...children];
  const descend = async (parent: PinnedPersonaDirectory, index: number): Promise<T> => {
    const child = segments[index];
    return child === undefined
      ? use(parent)
      : parent.withChildDirectory(child, create, (pinned) => descend(pinned, index + 1));
  };
  return withLinuxPinnedDirectory(anchor, false, path, (pinned) => descend(pinned, 0));
}

export async function withinPersonaDirectories<T>(
  files: PersonaFileContext,
  platform: string,
  children: ReadonlyArray<string>,
  create: boolean,
  use: (directory: PinnedPersonaDirectory) => Promise<T>,
): Promise<T> {
  if (platform === "linux") {
    return withinLinuxPersonaDirectories(files, children, create, use);
  }
  if (platform === "darwin") {
    const { architecture } = files;
    if (architecture !== "arm64" && architecture !== "x64")
      throw new Error("Darwin persona storage requires native macOS arm64 or x64.");
    return withinDarwinPersonaDirectories(files, architecture, children, create, use);
  }
  if (platform === "win32") {
    return withinWindowsPersonaDirectories(files, children, create, use);
  }
  throw new Error("Persona storage requires native handle-relative filesystem access.");
}
