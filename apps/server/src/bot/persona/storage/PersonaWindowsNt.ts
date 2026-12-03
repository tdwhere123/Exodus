import * as NodeModule from "node:module";

const OBJ_CASE_INSENSITIVE = 0x00000040;
export const SYNCHRONIZE = 0x00100000;
export const DELETE = 0x00010000;
export const FILE_LIST_DIRECTORY = 0x00000001;
const FILE_TRAVERSE = 0x00000020;
export const FILE_READ_ATTRIBUTES = 0x00000080;
export const FILE_WRITE_ATTRIBUTES = 0x00000100;
export const FILE_GENERIC_READ = 0x00120089;
export const FILE_GENERIC_WRITE = 0x00120116;
export const DIR_LIST_ACCESS =
  FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
export const DIR_TRAVERSE_ACCESS = FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
export const FILE_SHARE_ALL = 0x00000007;
export const FILE_OPEN = 0x00000001;
export const FILE_CREATE = 0x00000002;
export const FILE_DIRECTORY_FILE = 0x00000001;
export const FILE_SYNCHRONOUS_IO_NONALERT = 0x00000020;
export const FILE_NON_DIRECTORY_FILE = 0x00000040;
export const FILE_OPEN_FOR_BACKUP_INTENT = 0x00004000;
export const FILE_OPEN_REPARSE_POINT = 0x00200000;
export const FILE_ATTRIBUTE_READONLY = 0x00000001;
export const FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
export const FILE_ATTRIBUTE_DEVICE = 0x00000040;
export const FILE_ATTRIBUTE_NORMAL = 0x00000080;
export const FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400;
export const FILE_TYPE_DISK = 0x0001;
export const FILE_DISPOSITION_DELETE = 0x00000001;
export const FILE_DISPOSITION_POSIX_SEMANTICS = 0x00000002;
export const FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE = 0x00000010;

export const STATUS_SUCCESS = 0x00000000;
const STATUS_BUFFER_OVERFLOW = 0x80000005;
export const STATUS_NO_MORE_FILES = 0x80000006;
const STATUS_UNSUCCESSFUL = 0xc0000001;
export const STATUS_INVALID_INFO_CLASS = 0xc0000003;
export const STATUS_INVALID_PARAMETER = 0xc000000d;
export const STATUS_NO_SUCH_FILE = 0xc000000f;
const STATUS_END_OF_FILE = 0xc0000011;
export const STATUS_ACCESS_DENIED = 0xc0000022;
export const STATUS_OBJECT_NAME_NOT_FOUND = 0xc0000034;
export const STATUS_OBJECT_NAME_COLLISION = 0xc0000035;
export const STATUS_OBJECT_PATH_NOT_FOUND = 0xc000003a;
export const STATUS_SHARING_VIOLATION = 0xc0000043;
export const STATUS_FILE_IS_A_DIRECTORY = 0xc00000ba;
export const STATUS_NOT_SUPPORTED = 0xc00000bb;
export const STATUS_NOT_A_DIRECTORY = 0xc0000103;
export const STATUS_REPARSE_POINT_ENCOUNTERED = 0xc0000275;

const FILE_DIRECTORY_INFO_CLASS = 1;
const FILE_BASIC_INFO_CLASS = 4;
const FILE_LINK_INFO_CLASS = 11;
const FILE_DISPOSITION_INFO_CLASS = 13;
const FILE_DISPOSITION_INFO_EX_CLASS = 64;
const HEAP_ZERO_MEMORY = 0x00000008;
const OBJECT_ATTRIBUTES_SIZE = 48;
const UNICODE_STRING_OFFSET = 48;
const NAME_OFFSET = 64;
const IO_STATUS_BLOCK_SIZE = 16;
const BY_HANDLE_FILE_INFO_SIZE = 52;
const FILE_BASIC_INFO_SIZE = 40;
const IO_CHUNK_BYTES = 64 * 1024;
const INITIAL_DIR_BUFFER_BYTES = 64 * 1024;
const MAX_DIR_BUFFER_BYTES = 1024 * 1024;
const MAX_UNICODE_STRING_BYTES = 0xfffe;
const NTDLL = "exodus-persona-ntdll";
const KERNEL32 = "exodus-persona-kernel32";

export const ntSuccess = (status: number) => status >>> 0 < 0x80000000;

export interface WindowsFileInfo {
  readonly fileAttributes: number;
  readonly dev: bigint;
  readonly size: bigint;
  readonly nlink: bigint;
  readonly ino: bigint;
}

export interface WindowsRawDirectoryEntry {
  readonly name: string;
  readonly fileAttributes: number;
}

export interface WindowsNtCreateFileInput {
  readonly rootHandle: bigint;
  readonly name: string;
  readonly desiredAccess: number;
  readonly fileAttributes: number;
  readonly shareAccess: number;
  readonly createDisposition: number;
  readonly createOptions: number;
  readonly objectAttributes?: number;
}

export interface WindowsNtApi {
  readonly createFile: (input: WindowsNtCreateFileInput) => {
    readonly status: number;
    readonly handle: bigint;
  };
  readonly closeHandle: (handle: bigint) => void;
  readonly getFileType: (handle: bigint) => number;
  readonly getFileInfo: (handle: bigint) => WindowsFileInfo | undefined;
  readonly readFileChunk: (
    handle: bigint,
    maxBytes: number,
  ) => { readonly status: number; readonly bytes: Buffer };
  readonly writeFile: (handle: bigint, content: Uint8Array) => number;
  readonly flushFile: (handle: bigint) => number;
  readonly linkFile: (sourceHandle: bigint, destDirHandle: bigint, targetName: string) => number;
  readonly setDispositionEx: (handle: bigint, flags: number) => number;
  readonly setDisposition: (handle: bigint, deleteFile: boolean) => number;
  readonly clearReadonlyAttribute: (handle: bigint, currentAttributes: number) => number;
  readonly queryDirectory: (
    handle: bigint,
    restartScan: boolean,
  ) => { readonly status: number; readonly entries: ReadonlyArray<WindowsRawDirectoryEntry> };
}

const asFfiHandle = (handle: bigint) => BigInt.asIntN(64, handle);
const asUint64 = (value: bigint) => BigInt.asUintN(64, value);

// Packs 64-bit OBJECT_ATTRIBUTES + UNICODE_STRING + UTF-16LE name into one heap block.
export function encodeObjectAttributesBlock(
  baseAddress: bigint,
  rootHandle: bigint,
  name: string,
  attributes: number,
): Buffer {
  const nameBytes = Buffer.from(name, "utf16le");
  if (nameBytes.byteLength > MAX_UNICODE_STRING_BYTES) {
    throw new RangeError("Windows NT object name exceeds UNICODE_STRING limit.");
  }
  const block = Buffer.alloc(NAME_OFFSET + nameBytes.byteLength + 2);
  block.writeUInt32LE(OBJECT_ATTRIBUTES_SIZE, 0);
  block.writeBigUInt64LE(asUint64(rootHandle), 8);
  block.writeBigUInt64LE(asUint64(baseAddress + BigInt(UNICODE_STRING_OFFSET)), 16);
  block.writeUInt32LE(attributes >>> 0, 24);
  block.writeUInt16LE(nameBytes.byteLength, UNICODE_STRING_OFFSET);
  block.writeUInt16LE(nameBytes.byteLength + 2, UNICODE_STRING_OFFSET + 2);
  block.writeBigUInt64LE(asUint64(baseAddress + BigInt(NAME_OFFSET)), UNICODE_STRING_OFFSET + 8);
  nameBytes.copy(block, NAME_OFFSET);
  return block;
}

export function decodeByHandleFileInfo(buffer: Buffer): WindowsFileInfo {
  const sizeHigh = BigInt(buffer.readUInt32LE(32));
  const sizeLow = BigInt(buffer.readUInt32LE(36));
  const indexHigh = BigInt(buffer.readUInt32LE(44));
  const indexLow = BigInt(buffer.readUInt32LE(48));
  return {
    fileAttributes: buffer.readUInt32LE(0),
    dev: BigInt(buffer.readUInt32LE(28)),
    size: (sizeHigh << 32n) | sizeLow,
    nlink: BigInt(buffer.readUInt32LE(40)),
    ino: (indexHigh << 32n) | indexLow,
  };
}

export function encodeFileLinkInfo(destDirHandle: bigint, targetName: string): Buffer {
  const nameBytes = Buffer.from(targetName, "utf16le");
  const buffer = Buffer.alloc(Math.max(24, 20 + nameBytes.byteLength));
  buffer.writeBigUInt64LE(asUint64(destDirHandle), 8);
  buffer.writeUInt32LE(nameBytes.byteLength, 16);
  nameBytes.copy(buffer, 20);
  return buffer;
}

export function encodeClearReadonlyBasicInfo(currentAttributes: number): Buffer {
  const buffer = Buffer.alloc(FILE_BASIC_INFO_SIZE);
  const nextAttributes = currentAttributes & ~FILE_ATTRIBUTE_READONLY || FILE_ATTRIBUTE_NORMAL;
  buffer.writeUInt32LE(nextAttributes >>> 0, 32);
  return buffer;
}

export function decodeDirectoryEntries(
  buffer: Buffer,
  byteLength: number,
): ReadonlyArray<WindowsRawDirectoryEntry> {
  const entries: Array<WindowsRawDirectoryEntry> = [];
  const limit = Math.min(byteLength, buffer.byteLength);
  let offset = 0;
  while (offset + 64 <= limit) {
    const nextEntryOffset = buffer.readUInt32LE(offset);
    const fileAttributes = buffer.readUInt32LE(offset + 56);
    const fileNameLength = buffer.readUInt32LE(offset + 60);
    if (fileNameLength % 2 !== 0 || offset + 64 + fileNameLength > limit) {
      throw new Error("Malformed FILE_DIRECTORY_INFORMATION record.");
    }
    const name = buffer.subarray(offset + 64, offset + 64 + fileNameLength).toString("utf16le");
    if (name !== "." && name !== "..") entries.push({ name, fileAttributes });
    if (nextEntryOffset === 0) break;
    if (nextEntryOffset < 64 || offset + nextEntryOffset > limit) {
      throw new Error("Invalid FILE_DIRECTORY_INFORMATION offset.");
    }
    offset += nextEntryOffset;
  }
  return entries;
}

type FfiModule = typeof import("ffi-rs");

function makeObjectAttributesRunner(ffi: FfiModule, processHeap: bigint) {
  const { DataType, load } = ffi;
  return <T>(
    rootHandle: bigint,
    name: string,
    attributes: number,
    use: (oaPtr: bigint) => T,
  ): T => {
    const byteLength = NAME_OFFSET + Buffer.byteLength(name, "utf16le") + 2;
    const rawPtr = load({
      library: KERNEL32,
      funcName: "HeapAlloc",
      retType: DataType.BigInt,
      paramsType: [DataType.BigInt, DataType.U32, DataType.BigInt],
      paramsValue: [asFfiHandle(processHeap), HEAP_ZERO_MEMORY, BigInt(byteLength)],
    }) as bigint;
    if (rawPtr === 0n) throw new Error("HeapAlloc failed for Windows OBJECT_ATTRIBUTES.");
    try {
      const block = encodeObjectAttributesBlock(rawPtr, rootHandle, name, attributes);
      load({
        library: NTDLL,
        funcName: "RtlMoveMemory",
        retType: DataType.Void,
        paramsType: [DataType.BigInt, DataType.U8Array, DataType.BigInt],
        paramsValue: [asFfiHandle(rawPtr), block, BigInt(block.byteLength)],
      });
      return use(rawPtr);
    } finally {
      load({
        library: KERNEL32,
        funcName: "HeapFree",
        retType: DataType.I32,
        paramsType: [DataType.BigInt, DataType.U32, DataType.BigInt],
        paramsValue: [asFfiHandle(processHeap), 0, asFfiHandle(rawPtr)],
      });
    }
  };
}

function createNativeFileIo(ffi: FfiModule) {
  const { DataType, load } = ffi;
  const ioParams = [
    DataType.BigInt,
    DataType.BigInt,
    DataType.BigInt,
    DataType.BigInt,
    DataType.U8Array,
    DataType.U8Array,
    DataType.U32,
    DataType.BigInt,
    DataType.BigInt,
  ];
  const readFileChunk: WindowsNtApi["readFileChunk"] = (handle, maxBytes) => {
    const chunkLength = Math.min(Math.max(1, maxBytes), IO_CHUNK_BYTES);
    const buffer = Buffer.alloc(chunkLength);
    const iosb = Buffer.alloc(IO_STATUS_BLOCK_SIZE);
    const status =
      load({
        library: NTDLL,
        funcName: "NtReadFile",
        retType: DataType.U32,
        paramsType: ioParams,
        paramsValue: [asFfiHandle(handle), 0n, 0n, 0n, iosb, buffer, chunkLength, 0n, 0n],
      }) >>> 0;
    if (status === STATUS_END_OF_FILE) return { status: STATUS_SUCCESS, bytes: Buffer.alloc(0) };
    const bytesRead = ntSuccess(status) ? Number(iosb.readBigUInt64LE(8)) : 0;
    return { status, bytes: buffer.subarray(0, bytesRead) };
  };
  const writeFile: WindowsNtApi["writeFile"] = (handle, content) => {
    for (let offset = 0; offset < content.byteLength;) {
      const chunk = Buffer.from(
        content.subarray(offset, Math.min(content.byteLength, offset + IO_CHUNK_BYTES)),
      );
      const iosb = Buffer.alloc(IO_STATUS_BLOCK_SIZE);
      const status =
        load({
          library: NTDLL,
          funcName: "NtWriteFile",
          retType: DataType.U32,
          paramsType: ioParams,
          paramsValue: [asFfiHandle(handle), 0n, 0n, 0n, iosb, chunk, chunk.byteLength, 0n, 0n],
        }) >>> 0;
      if (!ntSuccess(status)) return status;
      const written = Number(iosb.readBigUInt64LE(8));
      if (written <= 0) return STATUS_UNSUCCESSFUL;
      offset += written;
    }
    return STATUS_SUCCESS;
  };
  const flushFile: WindowsNtApi["flushFile"] = (handle) =>
    load({
      library: NTDLL,
      funcName: "NtFlushBuffersFile",
      retType: DataType.U32,
      paramsType: [DataType.BigInt, DataType.U8Array],
      paramsValue: [asFfiHandle(handle), Buffer.alloc(IO_STATUS_BLOCK_SIZE)],
    }) >>> 0;
  return { readFileChunk, writeFile, flushFile };
}

function createNativeDirectoryQuery(ffi: FfiModule): WindowsNtApi["queryDirectory"] {
  const { DataType, load } = ffi;
  const paramsType = [
    DataType.BigInt,
    DataType.BigInt,
    DataType.BigInt,
    DataType.BigInt,
    DataType.U8Array,
    DataType.U8Array,
    DataType.U32,
    DataType.U32,
    DataType.U8,
    DataType.BigInt,
    DataType.U8,
  ];
  return (handle, restartScan) => {
    for (let size = INITIAL_DIR_BUFFER_BYTES; size <= MAX_DIR_BUFFER_BYTES; size *= 2) {
      const buffer = Buffer.alloc(size);
      const iosb = Buffer.alloc(IO_STATUS_BLOCK_SIZE);
      const status =
        load({
          library: NTDLL,
          funcName: "NtQueryDirectoryFile",
          retType: DataType.U32,
          paramsType,
          paramsValue: [
            asFfiHandle(handle),
            0n,
            0n,
            0n,
            iosb,
            buffer,
            size,
            FILE_DIRECTORY_INFO_CLASS,
            0,
            0n,
            restartScan ? 1 : 0,
          ],
        }) >>> 0;
      if (status === STATUS_NO_MORE_FILES || status === STATUS_NO_SUCH_FILE) {
        return { status, entries: [] };
      }
      if (status === STATUS_BUFFER_OVERFLOW) continue;
      if (!ntSuccess(status)) return { status, entries: [] };
      const written = Number(iosb.readBigUInt64LE(8));
      return { status: STATUS_SUCCESS, entries: decodeDirectoryEntries(buffer, written) };
    }
    return { status: STATUS_BUFFER_OVERFLOW, entries: [] };
  };
}

function createNativeMetadataOps(ffi: FfiModule) {
  const { DataType, load } = ffi;
  const setInfo = (handle: bigint, infoBuffer: Buffer, infoClass: number) =>
    load({
      library: NTDLL,
      funcName: "NtSetInformationFile",
      retType: DataType.U32,
      paramsType: [DataType.BigInt, DataType.U8Array, DataType.U8Array, DataType.U32, DataType.U32],
      paramsValue: [
        asFfiHandle(handle),
        Buffer.alloc(IO_STATUS_BLOCK_SIZE),
        infoBuffer,
        infoBuffer.byteLength,
        infoClass,
      ],
    }) >>> 0;
  return {
    closeHandle: (handle: bigint) => {
      if (handle === 0n) return;
      load({
        library: NTDLL,
        funcName: "NtClose",
        retType: DataType.U32,
        paramsType: [DataType.BigInt],
        paramsValue: [asFfiHandle(handle)],
      });
    },
    getFileType: (handle: bigint) =>
      load({
        library: KERNEL32,
        funcName: "GetFileType",
        retType: DataType.U32,
        paramsType: [DataType.BigInt],
        paramsValue: [asFfiHandle(handle)],
      }) >>> 0,
    getFileInfo: (handle: bigint) => {
      const info = Buffer.alloc(BY_HANDLE_FILE_INFO_SIZE);
      const ok = load({
        library: KERNEL32,
        funcName: "GetFileInformationByHandle",
        retType: DataType.I32,
        paramsType: [DataType.BigInt, DataType.U8Array],
        paramsValue: [asFfiHandle(handle), info],
      });
      return ok !== 0 ? decodeByHandleFileInfo(info) : undefined;
    },
    linkFile: (sourceHandle: bigint, destDirHandle: bigint, targetName: string) =>
      setInfo(sourceHandle, encodeFileLinkInfo(destDirHandle, targetName), FILE_LINK_INFO_CLASS),
    setDispositionEx: (handle: bigint, flags: number) => {
      const buffer = Buffer.alloc(4);
      buffer.writeUInt32LE(flags >>> 0, 0);
      return setInfo(handle, buffer, FILE_DISPOSITION_INFO_EX_CLASS);
    },
    setDisposition: (handle: bigint, deleteFile: boolean) =>
      setInfo(handle, Buffer.from([deleteFile ? 1 : 0]), FILE_DISPOSITION_INFO_CLASS),
    clearReadonlyAttribute: (handle: bigint, currentAttributes: number) =>
      setInfo(handle, encodeClearReadonlyBasicInfo(currentAttributes), FILE_BASIC_INFO_CLASS),
  };
}

const requireForFfi = NodeModule.createRequire(import.meta.url);
let cachedApi: WindowsNtApi | undefined;

function buildNativeWindowsNtApi(): WindowsNtApi {
  // oxlint-disable-next-line exodus/no-global-process-runtime -- ABI guard runs inside lazy native FFI loader.
  if (process.arch !== "x64" && process.arch !== "arm64") {
    // oxlint-disable-next-line exodus/no-global-process-runtime -- Diagnostic names unsupported native architecture.
    throw new Error(`Persona Windows storage requires 64-bit Windows (got ${process.arch}).`);
  }
  const ffi = requireForFfi("ffi-rs") as FfiModule;
  ffi.open({ library: NTDLL, path: "ntdll.dll" });
  ffi.open({ library: KERNEL32, path: "kernel32.dll" });
  const processHeap = ffi.load({
    library: KERNEL32,
    funcName: "GetProcessHeap",
    retType: ffi.DataType.BigInt,
    paramsType: [],
    paramsValue: [],
  }) as bigint;
  if (processHeap === 0n) throw new Error("GetProcessHeap returned a null handle.");
  const withObjectAttributes = makeObjectAttributesRunner(ffi, processHeap);
  const createFileParams = [
    ffi.DataType.U8Array,
    ffi.DataType.U32,
    ffi.DataType.BigInt,
    ffi.DataType.U8Array,
    ffi.DataType.BigInt,
    ffi.DataType.U32,
    ffi.DataType.U32,
    ffi.DataType.U32,
    ffi.DataType.U32,
    ffi.DataType.BigInt,
    ffi.DataType.U32,
  ];
  return {
    createFile: (input) =>
      withObjectAttributes(
        input.rootHandle,
        input.name,
        input.objectAttributes ?? OBJ_CASE_INSENSITIVE,
        (oaPtr) => {
          const handleOut = Buffer.alloc(8);
          const status =
            ffi.load({
              library: NTDLL,
              funcName: "NtCreateFile",
              retType: ffi.DataType.U32,
              paramsType: createFileParams,
              paramsValue: [
                handleOut,
                input.desiredAccess >>> 0,
                asFfiHandle(oaPtr),
                Buffer.alloc(IO_STATUS_BLOCK_SIZE),
                0n,
                input.fileAttributes >>> 0,
                input.shareAccess >>> 0,
                input.createDisposition >>> 0,
                input.createOptions >>> 0,
                0n,
                0,
              ],
            }) >>> 0;
          return { status, handle: handleOut.readBigUInt64LE(0) };
        },
      ),
    ...createNativeMetadataOps(ffi),
    ...createNativeFileIo(ffi),
    queryDirectory: createNativeDirectoryQuery(ffi),
  };
}

export function loadWindowsNtApi(): WindowsNtApi {
  cachedApi ??= buildNativeWindowsNtApi();
  return cachedApi;
}
