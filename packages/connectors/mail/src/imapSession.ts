// @effect-diagnostics globalTimers:off - close native TLS on a wall-clock deadline even if the peer stops sending.
import * as Schema from "effect/Schema";
import * as NodeBuffer from "node:buffer";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";
import { fetchAttributes, messageMetadata, previewText } from "./imapMessage.ts";

export class ImapReadError extends Schema.TaggedError<
  ImapReadError,
  { readonly brand: unique symbol }
>()("ImapReadError", {
  kind: Schema.Literals(["auth_failed", "transient_unavailable", "invalid_response"]),
}) {}
const isImapReadError = Schema.is(ImapReadError);
const invalid = (): never => {
  throw new ImapReadError({ kind: "invalid_response" });
};
const unauthorized = (): never => {
  throw new ImapReadError({ kind: "auth_failed" });
};
const temporary = (): never => {
  throw new ImapReadError({ kind: "transient_unavailable" });
};
const MAX_UID = 0xffffffff;
export const validUid = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_UID;
const quote = (s: string, max: number) => {
  if (!s.length || s.length > max || /[^\x20-\x7e]/.test(s)) return unauthorized();
  return '"' + s.replace(/["\\]/g, (c) => "\\" + c) + '"';
};
export type ImapEndpoint = {
  /** Both fields come from the host's approved account and outbound address guard, never a subscription. */
  hostname: string;
  address: string;
  port: number;
};
export type ImapCredentials = { user: string; appPassword: string };
export type ImapMessage = ReturnType<typeof messageMetadata>["message"];
export type ImapReader = {
  status: { uidValidity: number; uidNext: number };
  search: (first: number, last: number) => Promise<number[]>;
  read: (uid: number) => Promise<ImapMessage | null>;
};

/** Binary literals can contain arbitrary CRLF: consume their specified byte count, not a line split. */
function frameReader(socket: NodeTls.TLSSocket) {
  const chunks = socket[Symbol.asyncIterator]();
  let rest: NodeBuffer.Buffer = NodeBuffer.Buffer.alloc(0),
    total = 0;
  async function more() {
    const chunk = await chunks.next();
    if (chunk.done) return temporary();
    const buf = NodeBuffer.Buffer.from(chunk.value as NodeBuffer.Buffer);
    total += buf.length;
    if (total > 1024 * 1024 || rest.length + buf.length > 128 * 1024) return invalid();
    rest = NodeBuffer.Buffer.concat([rest, buf]);
  }
  return async () => {
    let frame = "",
      size = 0;
    for (;;) {
      let i;
      while ((i = rest.indexOf("\r\n")) < 0) {
        if (rest.length > 48 * 1024) return invalid();
        await more();
      }
      const line = rest.subarray(0, i).toString("latin1");
      rest = rest.subarray(i + 2);
      size += i + 2;
      if (size > 64 * 1024) return invalid();
      frame += line;
      const lit = /\{(\d+)\}$/.exec(line);
      if (!lit) return frame;
      const n = Number(lit[1]);
      if (!Number.isSafeInteger(n) || n > 32768 || size + n > 64 * 1024) return invalid();
      while (rest.length < n) await more();
      frame += "\r\n" + rest.subarray(0, n).toString("latin1");
      rest = rest.subarray(n);
      size += n;
    }
  };
}

async function readSession<T>(
  socket: NodeTls.TLSSocket,
  creds: ImapCredentials,
  mailbox: string,
  authorize: () => Promise<void>,
  collect: (reader: ImapReader) => Promise<T>,
) {
  const next = frameReader(socket);
  if (!/^\* OK(?: |$)/i.test(await next())) return unauthorized();
  let sequence = 0;
  async function run(cmd: string, auth = false) {
    await authorize();
    const tag = "Z" + String(++sequence);
    socket.write(tag + " " + cmd + "\r\n");
    const rows: string[] = [];
    for (;;) {
      const row = await next();
      if (row.startsWith(tag + " ")) {
        if (!/^OK(?: |$)/i.test(row.slice(tag.length + 1)))
          return auth ? unauthorized() : temporary();
        return rows;
      }
      if (!row.startsWith("* ") || /^\* BYE(?: |$)/i.test(row) || rows.length >= 256)
        return temporary();
      rows.push(row);
    }
  }
  await run("LOGIN " + quote(creds.user, 320) + " " + quote(creds.appPassword, 4096), true);
  const selected = await run("EXAMINE " + quote(mailbox, 255), true);
  function code(name: string) {
    const pattern = new RegExp("^\\* OK \\[" + name + " ([1-9][0-9]{0,9})\\](?: |$)", "i");
    const found = selected.flatMap((s) => {
      const match = pattern.exec(s);
      return match ? [Number(match[1])] : [];
    });
    if (found.length !== 1 || !validUid(found[0])) return invalid();
    return found[0];
  }
  const status = { uidValidity: code("UIDVALIDITY"), uidNext: code("UIDNEXT") };
  const fetch = async (uid: number, attrs: string) => {
    if (!validUid(uid)) return invalid();
    const rows = await run("UID FETCH " + uid + " (" + attrs + ")");
    const candidates = rows
      .map(fetchAttributes)
      .filter(
        (f) =>
          f !== null &&
          f.get("UID") === String(uid) &&
          (f.has("ENVELOPE") || [...f.keys()].some((k) => k.startsWith("BODY["))),
      );
    if (candidates.length > 1) return invalid();
    return candidates[0];
  };
  const result = await collect({
    status,
    search: async (first, last) => {
      if (!validUid(first) || !validUid(last) || last < first || last - first > 8191)
        return invalid();
      const rows = (await run("UID SEARCH UID " + first + ":" + last)).filter((x) =>
        /^\* SEARCH(?: |$)/i.test(x),
      );
      if (rows.length !== 1) return invalid();
      const values = rows[0]!.slice(8).trim();
      if (!values) return [];
      const tokens = values.split(/ +/);
      if (tokens.some((t) => !/^[1-9][0-9]{0,9}$/.test(t))) return invalid();
      const uids = tokens.map(Number);
      if (
        uids.some((x) => !validUid(x) || x < first || x > last) ||
        new Set(uids).size !== uids.length
      )
        return invalid();
      return uids.sort((a, b) => a - b);
    },
    read: async (uid) => {
      const fields = await fetch(
        uid,
        "UID INTERNALDATE ENVELOPE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (REFERENCES)]<0.1024>",
      );
      if (!fields) return null; // Expunged between SEARCH and UID FETCH.
      const { preview, message } = messageMetadata(fields, uid);
      if (!preview) return message;
      const section = "BODY[" + preview.section + "]<0>",
        body = await fetch(uid, "UID BODY.PEEK[" + preview.section + "]<0.4096>");
      if (!body) return null;
      const sample = body.get(section);
      if (typeof sample !== "string") return invalid();
      return { ...message, text: previewText(sample, preview) };
    },
  });
  await authorize();
  // Write LOGOUT on a successful poll. Do not keep the scheduler waiting for a peer's BYE;
  // the hard deadline/abort still destroys the socket if even flushing the close hangs.
  await new Promise<void>((resolve) => {
    if (socket.destroyed) return resolve();
    socket.once("close", resolve);
    socket.end("Z" + String(++sequence) + " LOGOUT\r\n", () => {
      socket.off("close", resolve);
      resolve();
    });
  });
  return result;
}

/** One verified implicit-TLS connection per scheduled batch. Abort/deadline close the actual socket;
 * no pool, reconnect, referral, STARTTLS fallback, IDLE, writes, or mark-as-read commands. */
export async function withImapReadSession<T>(
  options: {
    endpoint: ImapEndpoint;
    credentials: ImapCredentials;
    mailbox: string;
    signal: AbortSignal;
    authorize: () => Promise<void>;
    deadlineMs?: number;
  },
  collect: (reader: ImapReader) => Promise<T>,
  trust?: { ca: string },
) {
  const { endpoint: e, credentials, mailbox, signal } = options;
  if (
    !NodeNet.isIP(e.address) ||
    !Number.isInteger(e.port) ||
    e.port < 1 ||
    e.port > 65535 ||
    !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(e.hostname) ||
    NodeNet.isIP(e.hostname)
  )
    return unauthorized();
  const authorize = async () => {
    if (signal.aborted) return temporary();
    try {
      await options.authorize();
    } catch {
      return unauthorized();
    }
  };
  await authorize();
  if (signal.aborted) return temporary();
  const socket = NodeTls.connect({
    host: e.address,
    port: e.port,
    servername: e.hostname,
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
    ...(trust ? { ca: trust.ca } : {}),
  });
  const close = () => {
    socket.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  const timer = setTimeout(close, Math.min(25_000, Math.max(1, options.deadlineMs ?? 15_000)));
  try {
    return await readSession(socket, credentials, mailbox, authorize, collect);
  } catch (e) {
    if (isImapReadError(e)) throw e;
    return temporary();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    close();
  }
}
