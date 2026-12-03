// @effect-diagnostics-next-line nodeBuiltinImport:off -- win32.resolve normalizes Windows drive/UNC roots even in cross-platform tests.
import * as NodePath from "node:path";

import {
  assertSingleChildName,
  UnsafePersonaPath,
  type PersonaDirectoryEntry,
  type PersonaFileContext,
  type PersonaFileIdentity,
  type PersonaStagedRollbackExpectation,
  type PinnedPersonaDirectory,
} from "./PersonaFiles.ts";
import {
  DELETE,
  DIR_LIST_ACCESS,
  DIR_TRAVERSE_ACCESS,
  FILE_ATTRIBUTE_DEVICE,
  FILE_ATTRIBUTE_DIRECTORY,
  FILE_ATTRIBUTE_NORMAL,
  FILE_ATTRIBUTE_READONLY,
  FILE_ATTRIBUTE_REPARSE_POINT,
  FILE_CREATE,
  FILE_DIRECTORY_FILE,
  FILE_DISPOSITION_DELETE,
  FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE,
  FILE_DISPOSITION_POSIX_SEMANTICS,
  FILE_GENERIC_READ,
  FILE_GENERIC_WRITE,
  FILE_NON_DIRECTORY_FILE,
  FILE_OPEN,
  FILE_OPEN_FOR_BACKUP_INTENT,
  FILE_OPEN_REPARSE_POINT,
  FILE_READ_ATTRIBUTES,
  FILE_SHARE_ALL,
  FILE_SYNCHRONOUS_IO_NONALERT,
  FILE_TYPE_DISK,
  FILE_WRITE_ATTRIBUTES,
  loadWindowsNtApi,
  ntSuccess,
  STATUS_ACCESS_DENIED,
  STATUS_FILE_IS_A_DIRECTORY,
  STATUS_INVALID_INFO_CLASS,
  STATUS_INVALID_PARAMETER,
  STATUS_NO_MORE_FILES,
  STATUS_NO_SUCH_FILE,
  STATUS_NOT_A_DIRECTORY,
  STATUS_NOT_SUPPORTED,
  STATUS_OBJECT_NAME_COLLISION,
  STATUS_OBJECT_NAME_NOT_FOUND,
  STATUS_OBJECT_PATH_NOT_FOUND,
  STATUS_REPARSE_POINT_ENCOUNTERED,
  STATUS_SHARING_VIOLATION,
  SYNCHRONIZE,
  type WindowsFileInfo,
  type WindowsNtApi,
} from "./PersonaWindowsNt.ts";

const DRIVE_PATH_PATTERN = /^([A-Za-z]):[\\/](.*)$/;
const EXTENDED_DRIVE_PATTERN = /^\\\\\?\\([A-Za-z]):\\(.*)$/;
const EXTENDED_UNC_PATTERN = /^\\\\\?\\UNC\\([^\\/]+)\\([^\\/]+)(?:\\(.*))?$/i;
const UNC_PATH_PATTERN = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/](.*))?$/;

const POSIX_DELETE_FLAGS =
  FILE_DISPOSITION_DELETE |
  FILE_DISPOSITION_POSIX_SEMANTICS |
  FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE;

const errnoError = (code: string, status: number, operation: string) =>
  Object.assign(
    new Error(`Windows persona ${operation} failed (NTSTATUS 0x${(status >>> 0).toString(16)}).`),
    { code, ntStatus: status >>> 0 },
  );

function ntStatusError(status: number, operation: string): Error {
  switch (status >>> 0) {
    case STATUS_REPARSE_POINT_ENCOUNTERED:
      return new UnsafePersonaPath();
    case STATUS_NOT_A_DIRECTORY:
      return errnoError("ENOTDIR", status, operation);
    case STATUS_FILE_IS_A_DIRECTORY:
      return errnoError("EISDIR", status, operation);
    case STATUS_OBJECT_NAME_NOT_FOUND:
    case STATUS_OBJECT_PATH_NOT_FOUND:
    case STATUS_NO_SUCH_FILE:
      return errnoError("ENOENT", status, operation);
    case STATUS_OBJECT_NAME_COLLISION:
      return errnoError("EEXIST", status, operation);
    case STATUS_ACCESS_DENIED:
      return errnoError("EACCES", status, operation);
    case STATUS_SHARING_VIOLATION:
      return errnoError("EBUSY", status, operation);
    default:
      return errnoError("EIO", status, operation);
  }
}

const isWindowsRootedPath = (value: string) =>
  DRIVE_PATH_PATTERN.test(value) ||
  EXTENDED_DRIVE_PATTERN.test(value) ||
  EXTENDED_UNC_PATTERN.test(value) ||
  UNC_PATH_PATTERN.test(value);

function splitValidatedSegments(rest: string | undefined): ReadonlyArray<string> {
  if (!rest) return [];
  const trimmed = rest.replace(/[\\/]+$/, "");
  if (trimmed.length === 0) return [];
  return trimmed.split(/[\\/]/).map((segment) => assertSingleChildName(segment));
}

export function parseWindowsPersonaRoot(root: string): {
  readonly ntAnchor: string;
  readonly segments: ReadonlyArray<string>;
} {
  if (root.includes("\0")) throw new UnsafePersonaPath();
  const extendedUnc = EXTENDED_UNC_PATTERN.exec(root);
  if (extendedUnc) {
    const server = assertSingleChildName(extendedUnc[1]!);
    const share = assertSingleChildName(extendedUnc[2]!);
    return {
      ntAnchor: `\\??\\UNC\\${server}\\${share}\\`,
      segments: splitValidatedSegments(extendedUnc[3]),
    };
  }
  const extendedDrive = EXTENDED_DRIVE_PATTERN.exec(root);
  if (extendedDrive) {
    return {
      ntAnchor: `\\??\\${extendedDrive[1]!.toUpperCase()}:\\`,
      segments: splitValidatedSegments(extendedDrive[2]),
    };
  }
  if (root.startsWith("\\\\?\\") || root.startsWith("\\\\.\\") || !isWindowsRootedPath(root)) {
    throw new UnsafePersonaPath();
  }
  const normalized = NodePath.win32.resolve(root);
  const unc = UNC_PATH_PATTERN.exec(normalized);
  if (unc) {
    const server = assertSingleChildName(unc[1]!);
    const share = assertSingleChildName(unc[2]!);
    return {
      ntAnchor: `\\??\\UNC\\${server}\\${share}\\`,
      segments: splitValidatedSegments(unc[3]),
    };
  }
  const drive = DRIVE_PATH_PATTERN.exec(normalized);
  if (drive) {
    return {
      ntAnchor: `\\??\\${drive[1]!.toUpperCase()}:\\`,
      segments: splitValidatedSegments(drive[2]),
    };
  }
  throw new UnsafePersonaPath();
}

function assertRealDirectory(api: WindowsNtApi, handle: bigint): WindowsFileInfo {
  const info = api.getFileInfo(handle);
  if (info === undefined) throw errnoError("EIO", 0xc0000001, "statDir");
  if ((info.fileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0) {
    throw new UnsafePersonaPath();
  }
  if ((info.fileAttributes & FILE_ATTRIBUTE_DIRECTORY) === 0) {
    throw errnoError("ENOTDIR", STATUS_NOT_A_DIRECTORY, "verifyDir");
  }
  return info;
}

function assertRegularDiskFile(api: WindowsNtApi, handle: bigint): WindowsFileInfo {
  if (api.getFileType(handle) !== FILE_TYPE_DISK) throw new UnsafePersonaPath();
  const info = api.getFileInfo(handle);
  if (info === undefined) throw errnoError("EIO", 0xc0000001, "statFile");
  const forbidden = FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE;
  if ((info.fileAttributes & forbidden) !== 0) throw new UnsafePersonaPath();
  return info;
}

function readBoundedHandle(
  api: WindowsNtApi,
  handle: bigint,
  maxBytes: number,
): Uint8Array | undefined {
  const buffer = Buffer.alloc(maxBytes + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { status, bytes } = api.readFileChunk(handle, buffer.length - offset);
    if (!ntSuccess(status)) throw ntStatusError(status, "read");
    if (bytes.byteLength === 0) return buffer.subarray(0, offset);
    bytes.copy(buffer, offset);
    offset += bytes.byteLength;
  }
  return undefined;
}

function deleteOpenedHandle(api: WindowsNtApi, handle: bigint, fileAttributes: number): void {
  const status = api.setDispositionEx(handle, POSIX_DELETE_FLAGS);
  if (ntSuccess(status)) return;
  if (
    status !== STATUS_INVALID_INFO_CLASS &&
    status !== STATUS_INVALID_PARAMETER &&
    status !== STATUS_NOT_SUPPORTED
  ) {
    throw ntStatusError(status, "delete");
  }
  if ((fileAttributes & FILE_ATTRIBUTE_READONLY) !== 0) {
    // Reopen the already pinned handle by empty relative name to clear READONLY safely.
    const reopened = api.createFile({
      rootHandle: handle,
      name: "",
      desiredAccess: FILE_WRITE_ATTRIBUTES | SYNCHRONIZE,
      fileAttributes: 0,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_OPEN,
      createOptions:
        FILE_OPEN_REPARSE_POINT | FILE_OPEN_FOR_BACKUP_INTENT | FILE_SYNCHRONOUS_IO_NONALERT,
    });
    if (!ntSuccess(reopened.status)) throw ntStatusError(reopened.status, "clearReadonlyOpen");
    try {
      const clearStatus = api.clearReadonlyAttribute(reopened.handle, fileAttributes);
      if (!ntSuccess(clearStatus)) throw ntStatusError(clearStatus, "clearReadonly");
    } finally {
      api.closeHandle(reopened.handle);
    }
  }
  const fallback = api.setDisposition(handle, true);
  if (!ntSuccess(fallback)) throw ntStatusError(fallback, "deleteFallback");
}

function openDirectoryHandle(
  api: WindowsNtApi,
  rootHandle: bigint,
  name: string,
  createOptions: number,
  allowTraverseOnly: boolean,
) {
  const first = api.createFile({
    rootHandle,
    name,
    desiredAccess: DIR_LIST_ACCESS,
    fileAttributes: 0,
    shareAccess: FILE_SHARE_ALL,
    createDisposition: FILE_OPEN,
    createOptions,
  });
  if (first.status === STATUS_ACCESS_DENIED && allowTraverseOnly) {
    return api.createFile({
      rootHandle,
      name,
      desiredAccess: DIR_TRAVERSE_ACCESS,
      fileAttributes: 0,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_OPEN,
      createOptions,
    });
  }
  return first;
}

class WindowsPinnedDirectory implements PinnedPersonaDirectory {
  readonly handle: bigint;
  private readonly api: WindowsNtApi;

  constructor(api: WindowsNtApi, handle: bigint) {
    this.api = api;
    this.handle = handle;
  }

  withChildDirectory<T>(
    name: string,
    create: boolean,
    use: (directory: PinnedPersonaDirectory) => Promise<T>,
  ): Promise<T> {
    return this.openChildDirectory(name, create, false, use);
  }

  async openChildDirectory<T>(
    name: string,
    create: boolean,
    allowTraverseOnly: boolean,
    use: (directory: WindowsPinnedDirectory) => Promise<T>,
  ): Promise<T> {
    assertSingleChildName(name);
    const openOptions =
      FILE_OPEN_REPARSE_POINT | FILE_OPEN_FOR_BACKUP_INTENT | FILE_SYNCHRONOUS_IO_NONALERT;
    // Open existing before create: unprivileged users lack Create Folder rights on ancestors like C:\.
    let opened = openDirectoryHandle(this.api, this.handle, name, openOptions, allowTraverseOnly);
    if (opened.status === STATUS_OBJECT_NAME_NOT_FOUND && create) {
      opened = this.api.createFile({
        rootHandle: this.handle,
        name,
        desiredAccess: DIR_LIST_ACCESS,
        fileAttributes: FILE_ATTRIBUTE_NORMAL,
        shareAccess: FILE_SHARE_ALL,
        createDisposition: FILE_CREATE,
        createOptions: FILE_DIRECTORY_FILE | openOptions,
      });
      if (opened.status === STATUS_OBJECT_NAME_COLLISION) {
        opened = openDirectoryHandle(this.api, this.handle, name, openOptions, allowTraverseOnly);
      }
    }
    if (!ntSuccess(opened.status)) throw ntStatusError(opened.status, create ? "mkdir" : "openDir");
    try {
      assertRealDirectory(this.api, opened.handle);
      return await use(new WindowsPinnedDirectory(this.api, opened.handle));
    } finally {
      this.api.closeHandle(opened.handle);
    }
  }

  async readRegularFile(name: string, maxBytes: number): Promise<Uint8Array | undefined> {
    assertSingleChildName(name);
    const opened = this.api.createFile({
      rootHandle: this.handle,
      name,
      desiredAccess: FILE_GENERIC_READ | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      fileAttributes: 0,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_OPEN,
      createOptions:
        FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
    });
    if (opened.status === STATUS_FILE_IS_A_DIRECTORY) throw new UnsafePersonaPath();
    if (!ntSuccess(opened.status)) throw ntStatusError(opened.status, "openRead");
    try {
      const info = assertRegularDiskFile(this.api, opened.handle);
      if (info.size > BigInt(maxBytes)) return undefined;
      return readBoundedHandle(this.api, opened.handle, maxBytes);
    } finally {
      this.api.closeHandle(opened.handle);
    }
  }

  async writeExclusiveFile(name: string, content: Uint8Array): Promise<void> {
    assertSingleChildName(name);
    const opened = this.api.createFile({
      rootHandle: this.handle,
      name,
      desiredAccess: FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      fileAttributes: FILE_ATTRIBUTE_NORMAL,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_CREATE,
      createOptions:
        FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
    });
    if (!ntSuccess(opened.status)) throw ntStatusError(opened.status, "openWrite");
    try {
      if (content.byteLength > 0) {
        const writeStatus = this.api.writeFile(opened.handle, content);
        if (!ntSuccess(writeStatus)) throw ntStatusError(writeStatus, "write");
      }
      const flushStatus = this.api.flushFile(opened.handle);
      if (!ntSuccess(flushStatus)) throw ntStatusError(flushStatus, "flush");
    } finally {
      this.api.closeHandle(opened.handle);
    }
  }

  async hardLinkTo(
    sourceName: string,
    destination: PinnedPersonaDirectory,
    targetName: string,
  ): Promise<PersonaFileIdentity> {
    assertSingleChildName(sourceName);
    assertSingleChildName(targetName);
    if (!(destination instanceof WindowsPinnedDirectory)) {
      throw new Error("Windows persona hard links require a Windows pinned destination.");
    }
    const opened = this.api.createFile({
      rootHandle: this.handle,
      name: sourceName,
      desiredAccess: FILE_WRITE_ATTRIBUTES | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      fileAttributes: 0,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_OPEN,
      createOptions:
        FILE_OPEN_REPARSE_POINT | FILE_OPEN_FOR_BACKUP_INTENT | FILE_SYNCHRONOUS_IO_NONALERT,
    });
    if (!ntSuccess(opened.status)) throw ntStatusError(opened.status, "openLinkSource");
    try {
      const info = assertRegularDiskFile(this.api, opened.handle);
      const linkStatus = this.api.linkFile(opened.handle, destination.handle, targetName);
      if (!ntSuccess(linkStatus)) throw ntStatusError(linkStatus, "link");
      return { dev: info.dev, ino: info.ino };
    } finally {
      this.api.closeHandle(opened.handle);
    }
  }

  async unlinkChild(name: string): Promise<void> {
    assertSingleChildName(name);
    const opened = this.api.createFile({
      rootHandle: this.handle,
      name,
      desiredAccess: DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      fileAttributes: 0,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_OPEN,
      createOptions:
        FILE_OPEN_REPARSE_POINT | FILE_OPEN_FOR_BACKUP_INTENT | FILE_SYNCHRONOUS_IO_NONALERT,
    });
    if (!ntSuccess(opened.status)) throw ntStatusError(opened.status, "openUnlink");
    try {
      const info = this.api.getFileInfo(opened.handle);
      if (info === undefined) throw errnoError("EIO", 0xc0000001, "statUnlink");
      const isRealDir =
        (info.fileAttributes & FILE_ATTRIBUTE_DIRECTORY) !== 0 &&
        (info.fileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) === 0;
      if (isRealDir) throw errnoError("EISDIR", STATUS_FILE_IS_A_DIRECTORY, "unlink");
      deleteOpenedHandle(this.api, opened.handle, info.fileAttributes);
    } finally {
      this.api.closeHandle(opened.handle);
    }
  }

  async unlinkIfUnreferencedStaged(
    name: string,
    expected: PersonaStagedRollbackExpectation,
  ): Promise<void> {
    assertSingleChildName(name);
    const opened = this.api.createFile({
      rootHandle: this.handle,
      name,
      desiredAccess: FILE_GENERIC_READ | DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
      fileAttributes: 0,
      shareAccess: FILE_SHARE_ALL,
      createDisposition: FILE_OPEN,
      createOptions:
        FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
    });
    if (opened.status === STATUS_FILE_IS_A_DIRECTORY) throw new UnsafePersonaPath();
    if (!ntSuccess(opened.status)) throw ntStatusError(opened.status, "openRollback");
    try {
      const initial = assertRegularDiskFile(this.api, opened.handle);
      if (initial.size > BigInt(expected.maxBytes)) return;
      const bytes = readBoundedHandle(this.api, opened.handle, expected.maxBytes);
      if (!expected.matchesDigest(bytes, expected.digest)) return;
      const info = assertRegularDiskFile(this.api, opened.handle);
      if (info.dev === expected.dev && info.ino === expected.ino && info.nlink === 2n) {
        deleteOpenedHandle(this.api, opened.handle, info.fileAttributes);
      }
    } finally {
      this.api.closeHandle(opened.handle);
    }
  }

  async listEntries(): Promise<ReadonlyArray<PersonaDirectoryEntry>> {
    const entries: Array<PersonaDirectoryEntry> = [];
    for (let restart = true; ; restart = false) {
      const batch = this.api.queryDirectory(this.handle, restart);
      if (batch.status === STATUS_NO_MORE_FILES || batch.status === STATUS_NO_SUCH_FILE) {
        return entries;
      }
      if (!ntSuccess(batch.status)) throw ntStatusError(batch.status, "list");
      for (const entry of batch.entries) {
        const isRealDirectory =
          (entry.fileAttributes & FILE_ATTRIBUTE_DIRECTORY) !== 0 &&
          (entry.fileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) === 0;
        entries.push({ name: entry.name, isRealDirectory });
      }
    }
  }
}

export async function withinWindowsPersonaDirectories<T>(
  files: PersonaFileContext,
  children: ReadonlyArray<string>,
  create: boolean,
  use: (directory: PinnedPersonaDirectory) => Promise<T>,
  api: WindowsNtApi = loadWindowsNtApi(),
): Promise<T> {
  const candidateRoot = isWindowsRootedPath(files.root)
    ? files.root
    : files.path.resolve(files.root);
  const { ntAnchor, segments } = parseWindowsPersonaRoot(candidateRoot);
  const childSegments = children.map((segment) => assertSingleChildName(segment));
  const allSegments = [...segments, ...childSegments];
  const anchorOptions =
    FILE_DIRECTORY_FILE | FILE_OPEN_FOR_BACKUP_INTENT | FILE_SYNCHRONOUS_IO_NONALERT;
  const anchor = openDirectoryHandle(api, 0n, ntAnchor, anchorOptions, true);
  if (!ntSuccess(anchor.status)) throw ntStatusError(anchor.status, "openAnchor");
  try {
    assertRealDirectory(api, anchor.handle);
    const rootDir = new WindowsPinnedDirectory(api, anchor.handle);
    const descend = async (parent: WindowsPinnedDirectory, index: number): Promise<T> => {
      const child = allSegments[index];
      if (child === undefined) return use(parent);
      const allowTraverseOnly = index < allSegments.length - 1;
      return parent.openChildDirectory(child, create, allowTraverseOnly, (pinned) =>
        descend(pinned, index + 1),
      );
    };
    return await descend(rootDir, 0);
  } finally {
    api.closeHandle(anchor.handle);
  }
}
