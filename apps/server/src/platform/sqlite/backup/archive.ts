// @effect-diagnostics nodeBuiltinImport:off -- the backup archive is a gzip ustar stream.
import { once } from "node:events";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeZlib from "node:zlib";

const BLOCK = 512;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024 * 1024 - 1;

export class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveError";
  }
}

const safeArchivePath = (archivePath: string) => {
  if (
    archivePath.length === 0 ||
    archivePath.startsWith("/") ||
    archivePath.includes("\0") ||
    archivePath.includes("\\") ||
    archivePath.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new ArchiveError(`Refusing archive path ${archivePath}.`);
  }
};

const putOctal = (header: Buffer, offset: number, length: number, value: number) => {
  const text = value.toString(8).padStart(length - 1, "0").slice(-(length - 1));
  header.write(text, offset, "ascii");
  header[offset + length - 1] = 0;
};

const headerFor = (name: string, size: number, type: string) => {
  const header = Buffer.alloc(BLOCK);
  const bytes = Buffer.from(name, "utf8");
  bytes.copy(header, 0, 0, Math.min(100, bytes.length));
  putOctal(header, 100, 8, type === "0" ? 0o644 : 0o644);
  putOctal(header, 108, 8, 0);
  putOctal(header, 116, 8, 0);
  putOctal(header, 124, 12, size);
  putOctal(header, 136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header.write(type, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  const checksum = sum.toString(8).padStart(6, "0");
  header.write(checksum, 148, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
};

const paxRecord = (key: string, value: string) => {
  const suffix = ` ${key}=${value}\n`;
  let digits = 1;
  while (true) {
    const length = digits + Buffer.byteLength(suffix);
    if (String(length).length === digits) return `${length}${suffix}`;
    digits += 1;
  }
};

const paddingLength = (size: number) => {
  const remainder = size % BLOCK;
  return remainder === 0 ? 0 : BLOCK - remainder;
};

const writeChunk = async (stream: NodeZlib.Gzip, chunk: Buffer) => {
  if (!stream.write(chunk)) await once(stream, "drain");
};

export const hashFile = async (filePath: string) => {
  const hash = NodeCrypto.createHash("sha256");
  let bytes = 0;
  const handle = await NodeFSP.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      bytes += bytesRead;
      if (bytes > MAX_ENTRY_BYTES) throw new ArchiveError("A backup file exceeds the ustar size limit.");
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return { sha256: hash.digest("hex"), bytes };
};

export const writeArchive = async (
  outputPath: string,
  members: ReadonlyArray<{ readonly archivePath: string; readonly sourcePath: string }>,
) => {
  for (const member of members) safeArchivePath(member.archivePath);
  await NodeFSP.mkdir(NodePathDir(outputPath), { recursive: true });
  const gzip = NodeZlib.createGzip();
  const output = NodeFS.createWriteStream(outputPath, { mode: 0o600 });
  const finished = once(output, "finish");
  const aborted = new Promise<never>((_resolve, reject) => {
    gzip.once("error", reject);
    output.once("error", reject);
  });
  gzip.pipe(output);
  const writeMember = async (archivePath: string, size: number, read: () => AsyncIterable<Buffer>) => {
    const bytes = Buffer.from(archivePath, "utf8");
    if (bytes.length > 100) {
      const record = Buffer.from(paxRecord("path", archivePath));
      await writeChunk(gzip, headerFor("./PaxHeaders.0/path", record.length, "x"));
      await writeChunk(gzip, record);
      await writeChunk(gzip, Buffer.alloc(paddingLength(record.length)));
    }
    await writeChunk(gzip, headerFor(bytes.length > 100 ? "entry" : archivePath, size, "0"));
    for await (const chunk of read()) await writeChunk(gzip, chunk);
    const pad = paddingLength(size);
    if (pad > 0) await writeChunk(gzip, Buffer.alloc(pad));
  };
  for (const member of members) {
    const info = await NodeFSP.stat(member.sourcePath);
    await writeMember(member.archivePath, info.size, async function* () {
      const handle = await NodeFSP.open(member.sourcePath, "r");
      try {
        const buffer = Buffer.alloc(64 * 1024);
        while (true) {
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
          if (bytesRead === 0) return;
          yield Buffer.from(buffer.subarray(0, bytesRead));
        }
      } finally {
        await handle.close();
      }
    });
  }
  await writeChunk(gzip, Buffer.alloc(BLOCK * 2));
  gzip.end();
  await Promise.race([finished, aborted]);
};

const NodePathDir = (filePath: string) => {
  const slash = filePath.lastIndexOf("/");
  return slash <= 0 ? "." : filePath.slice(0, slash);
};

export interface ArchiveMember {
  readonly path: string;
  readonly size: number;
  read(): AsyncGenerator<Buffer>;
}

class ByteQueue {
  private readonly chunks: Buffer[] = [];
  private queued = 0;
  push(chunk: Buffer) {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.queued += chunk.length;
  }
  get available() {
    return this.queued;
  }
  take(size: number) {
    if (this.queued < size) return undefined;
    const out = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const head = this.chunks[0]!;
      const take = Math.min(head.length, size - offset);
      head.copy(out, offset, 0, take);
      offset += take;
      this.queued -= take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    return out;
  }
}

const readOctal = (header: Buffer, offset: number, length: number) => {
  const text = header.subarray(offset, offset + length).toString("ascii").replace(/\0[\s\S]*$/, "").trim();
  if (text.length === 0) return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) throw new ArchiveError("The archive has an invalid size.");
  return value;
};

const parsePax = (body: Buffer) => {
  const text = body.toString("utf8");
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < text.length) {
    const space = text.indexOf(" ", offset);
    if (space < 0) break;
    const length = Number(text.slice(offset, space));
    if (!Number.isInteger(length) || length <= 0 || offset + length > text.length) {
      throw new ArchiveError("The archive has a damaged extended header.");
    }
    const record = text.slice(offset, offset + length);
    const equals = record.indexOf("=");
    if (equals > 0) records.set(record.slice(space - offset + 1, equals), record.slice(equals + 1, -1));
    offset += length;
  }
  return records;
};

const headerName = (header: Buffer) => {
  const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
  const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
  return prefix.length > 0 ? `${prefix}/${name}` : name;
};

export const readArchive = async (
  archivePath: string,
  visit: (member: ArchiveMember) => Promise<void>,
) => {
  const gunzip = NodeZlib.createGunzip();
  NodeFS.createReadStream(archivePath).pipe(gunzip);
  const queue = new ByteQueue();
  const iterator = gunzip[Symbol.asyncIterator]();
  let done = false;
  const pull = async (size: number) => {
    while (queue.available < size) {
      if (done) return undefined;
      const next = await iterator.next();
      if (next.done) {
        done = true;
        return queue.available >= size ? queue.take(size) : undefined;
      }
      queue.push(Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value));
    }
    return queue.take(size);
  };
  let pending: { readonly path: string; readonly pax: Map<string, string> } | undefined;
  while (true) {
    const header = await pull(BLOCK);
    if (header === undefined) throw new ArchiveError("The archive ended early.");
    if (header.every((byte) => byte === 0)) {
      const next = await pull(BLOCK);
      if (next === undefined || !next.every((byte) => byte === 0)) {
        throw new ArchiveError("The archive is missing its end marker.");
      }
      return;
    }
    const checksumHeader = Buffer.from(header);
    checksumHeader.fill(0x20, 148, 156);
    let checksum = 0;
    for (const byte of checksumHeader) checksum += byte;
    if (checksum !== readOctal(header, 148, 8)) {
      throw new ArchiveError("An archive header checksum does not match.");
    }
    const size = readOctal(header, 124, 12);
    if (size > MAX_ENTRY_BYTES) throw new ArchiveError("An archive entry is too large.");
    const type = String.fromCharCode(header[156] ?? 0);
    const rawName = pending?.pax.get("path") ?? headerName(header);
    pending = undefined;
    let consumed = 0;
    const readBody = async function* () {
      while (consumed < size) {
        const chunk = await pull(Math.min(64 * 1024, size - consumed));
        if (chunk === undefined) throw new ArchiveError("The archive ended inside a file.");
        consumed += chunk.length;
        yield chunk;
      }
    };
    if (type === "x" || type === "g" || type === "L") {
      const parts: Buffer[] = [];
      for await (const chunk of readBody()) parts.push(chunk);
      if (type === "x") pending = { path: rawName, pax: parsePax(Buffer.concat(parts)) };
    } else if (type === "0" || type === "\0") {
      safeArchivePath(rawName);
      let reading = false;
      await visit({
        path: rawName,
        size,
        async *read() {
          if (reading) throw new ArchiveError("An archive entry was read twice.");
          reading = true;
          yield* readBody();
        },
      });
      if (consumed !== size) throw new ArchiveError(`Archive entry ${rawName} was not fully read.`);
    } else {
      for await (const _chunk of readBody()) {
        // Unknown entry types are skipped so a foreign tar cannot smuggle a partial read.
      }
    }
    const pad = paddingLength(size);
    if (pad > 0) {
      const skipped = await pull(pad);
      if (skipped === undefined) throw new ArchiveError("The archive ended inside padding.");
    }
  }
};
