// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node owns descriptor data I/O; libc owns only the missing *at operations.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeUtil from "node:util";
import * as HostProcess from "@exodus/shared/HostProcess";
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

const load = NodeModule.createRequire(import.meta.url);
const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } =
  NodeFS.constants;
const O_CLOEXEC_DARWIN = 0x01000000;
const directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW;

type DarwinArchitecture = "arm64" | "x64";

function loadDarwinAt(architecture: DarwinArchitecture) {
  // FFI must match the actual process ABI even if an enclosing Effect substitutes its host references.
  if (
    HostProcess.Platform.defaultValue() !== "darwin" ||
    HostProcess.Architecture.defaultValue() !== architecture
  ) {
    throw new Error("Darwin persona storage requires a matching native macOS ABI.");
  }
  const ffi = load("koffi") as typeof import("koffi");
  const libc = ffi.load("/usr/lib/libSystem.B.dylib");
  const openat = libc.func("int openat(int, const char *, int, ...)");
  const mkdirat = libc.func("int mkdirat(int, const char *, uint16_t)");
  const linkat = libc.func("int linkat(int, const char *, int, const char *, int)");
  const unlinkat = libc.func("int unlinkat(int, const char *, int)");
  // Intel macOS exports the 64-bit inode ABI under suffixed names; arm64 has only this ABI.
  const inode64 = architecture === "x64" ? "$INODE64" : "";
  const fdopendir = libc.func("fdopendir" + inode64, "void *", ["int"]);
  const readdir = libc.func("readdir" + inode64, "void *", ["void *"]);
  const closedir = libc.func("int closedir(void *)");
  const error = () => {
    const errno = ffi.errno();
    const code = errno > 0 ? NodeUtil.getSystemErrorName(-errno) : "EIO";
    return Object.assign(new Error("Persona filesystem operation failed: " + code), { code });
  };
  const check = (result: number) => {
    if (result < 0) throw error();
    return result;
  };
  const open = (fd: number, name: string, flags: number, mode?: number): number =>
    check(
      mode === undefined
        ? openat(fd, name, flags | O_CLOEXEC_DARWIN)
        : openat(fd, name, flags | O_CLOEXEC_DARWIN, "int", mode),
    );
  return {
    open,
    mkdir: (fd: number, name: string) => check(mkdirat(fd, name, 0o700)),
    link: (src: number, name: string, dst: number, target: string) =>
      check(linkat(src, name, dst, target, 0)),
    unlink: (fd: number, name: string) => check(unlinkat(fd, name, 0)),
    list(fd: number): PersonaDirectoryEntry[] {
      // A fresh open file description ensures a second enumeration starts at the first entry.
      const duplicate = open(fd, ".", directoryFlags);
      const dir: bigint | null = fdopendir(duplicate);
      if (dir === null) {
        const cause = error();
        NodeFS.closeSync(duplicate);
        throw cause;
      }
      const result: PersonaDirectoryEntry[] = [];
      try {
        for (;;) {
          ffi.errno(0);
          const record: bigint | null = readdir(dir);
          if (record === null) {
            if (ffi.errno() !== 0) throw error();
            break;
          }
          // Darwin struct dirent64: ino + seekoff, reclen, namlen, type, name.
          const recordBytes = Number(ffi.decode(record, 16, "uint16_t"));
          const nameBytes = Number(ffi.decode(record, 18, "uint16_t"));
          if (nameBytes === 0 || nameBytes >= 1024 || 21 + nameBytes + 1 > recordBytes)
            throw new Error("Invalid Darwin directory entry.");
          const name = ffi.decode.string(record + 21n, nameBytes);
          if (name !== "." && name !== "..")
            result.push({ name, isRealDirectory: Number(ffi.decode(record, 20, "uint8_t")) === 4 });
        }
        return result;
      } finally {
        check(closedir(dir));
      }
    },
  };
}

type DarwinAt = ReturnType<typeof loadDarwinAt>;
const systems: Partial<Record<DarwinArchitecture, DarwinAt>> = {};

function withFile<T>(
  api: DarwinAt,
  parent: number,
  name: string,
  flags: number,
  use: (fd: number) => T,
  mode?: number,
): T {
  const fd = api.open(parent, assertSingleChildName(name), flags | O_NOFOLLOW | O_NONBLOCK, mode);
  try {
    if (!NodeFS.fstatSync(fd).isFile()) throw new UnsafePersonaPath();
    return use(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}

function readBounded(fd: number, max: number) {
  if (NodeFS.fstatSync(fd).size > max) return undefined;
  const bytes = Buffer.alloc(max + 1);
  let at = 0;
  while (at < bytes.length) {
    const n = NodeFS.readSync(fd, bytes, at, bytes.length - at, at);
    if (n === 0) return bytes.subarray(0, at);
    at += n;
  }
  return undefined;
}

class DarwinDirectory implements PinnedPersonaDirectory {
  readonly fd: number;
  readonly api: DarwinAt;
  constructor(fd: number, api: DarwinAt) {
    this.fd = fd;
    this.api = api;
  }
  async withChildDirectory<T>(
    name: string,
    create: boolean,
    use: (child: PinnedPersonaDirectory) => Promise<T>,
  ): Promise<T> {
    assertSingleChildName(name);
    if (create) {
      try {
        this.api.mkdir(this.fd, name);
      } catch (e) {
        if (!hasCode(e, "EEXIST")) throw e;
      }
    }
    const child = this.api.open(this.fd, name, directoryFlags);
    try {
      return await use(new DarwinDirectory(child, this.api));
    } finally {
      NodeFS.closeSync(child);
    }
  }
  async readRegularFile(name: string, max: number) {
    return withFile(this.api, this.fd, name, O_RDONLY, (fd) => readBounded(fd, max));
  }
  async writeExclusiveFile(name: string, content: Uint8Array) {
    withFile(
      this.api,
      this.fd,
      name,
      O_CREAT | O_EXCL | O_WRONLY,
      (fd) => {
        NodeFS.writeFileSync(fd, content);
        NodeFS.fsyncSync(fd);
      },
      0o600,
    );
  }
  async hardLinkTo(
    name: string,
    destination: PinnedPersonaDirectory,
    target: string,
  ): Promise<PersonaFileIdentity> {
    if (!(destination instanceof DarwinDirectory)) throw new UnsafePersonaPath();
    assertSingleChildName(target);
    return withFile(this.api, this.fd, name, O_RDONLY, (fd) => {
      const info = NodeFS.fstatSync(fd, { bigint: true });
      this.api.link(this.fd, name, destination.fd, target);
      return { dev: info.dev, ino: info.ino };
    });
  }
  async unlinkChild(name: string) {
    this.api.unlink(this.fd, assertSingleChildName(name));
  }
  async unlinkIfUnreferencedStaged(name: string, expected: PersonaStagedRollbackExpectation) {
    withFile(this.api, this.fd, name, O_RDONLY, (fd) => {
      if (!expected.matchesDigest(readBounded(fd, expected.maxBytes), expected.digest)) return;
      const info = NodeFS.fstatSync(fd, { bigint: true });
      if (info.dev === expected.dev && info.ino === expected.ino && info.nlink === 2n)
        this.api.unlink(this.fd, name);
    });
  }
  async listEntries() {
    return this.api.list(this.fd);
  }
}

export async function withinDarwinPersonaDirectories<T>(
  files: PersonaFileContext,
  architecture: DarwinArchitecture,
  children: ReadonlyArray<string>,
  create: boolean,
  use: (directory: PinnedPersonaDirectory) => Promise<T>,
) {
  const api = (systems[architecture] ??= loadDarwinAt(architecture));
  const rootParts = files.path
    .resolve(files.root)
    .split("/")
    .filter(Boolean)
    .map(assertSingleChildName);
  // Stock macOS aliases /tmp, /var and /etc point into /private. Normalize only these OS-owned names.
  if (["tmp", "var", "etc"].includes(rootParts[0] ?? "")) rootParts.unshift("private");
  const names = [...rootParts, ...children.map(assertSingleChildName)];
  const root = NodeFS.openSync("/", directoryFlags);
  const descend = (dir: PinnedPersonaDirectory, index: number): Promise<T> =>
    index === names.length
      ? use(dir)
      : dir.withChildDirectory(names[index]!, create, (child) => descend(child, index + 1));
  try {
    return await descend(new DarwinDirectory(root, api), 0);
  } finally {
    NodeFS.closeSync(root);
  }
}
