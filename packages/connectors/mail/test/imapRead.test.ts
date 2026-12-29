// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - native loopback TLS fixture and disposable certificate only.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";
import type * as NodeNet from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { withImapReadSession } from "../src/imapSession.ts";
import {
  decodeImapCursor,
  encodeImapCursor,
  imapMessageEntityKey,
  readImapBatch,
  type ImapCursor,
} from "../src/imapSync.ts";

describe("read-only short IMAP sessions (real TLS sockets to a synthetic mailbox)", () => {
  let key = "",
    cert = "";
  beforeAll(() => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-imap-test-"));
    try {
      NodeChildProcess.execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-days",
          "1",
          "-subj",
          "/CN=imap.test",
          "-addext",
          "subjectAltName=DNS:imap.test",
          "-keyout",
          NodePath.join(dir, "key.pem"),
          "-out",
          NodePath.join(dir, "cert.pem"),
        ],
        { stdio: "ignore", timeout: 10000 },
      );
      key = NodeFS.readFileSync(NodePath.join(dir, "key.pem"), "utf8");
      cert = NodeFS.readFileSync(NodePath.join(dir, "cert.pem"), "utf8");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
  afterAll(() => {
    key = "";
    cert = "";
  });
  async function fixture(
    f: (ctx: {
      state: {
        validity: number;
        next: number;
        auth: boolean;
        allow: boolean;
        stall: boolean;
        revokeAtMetadata: boolean;
        onlyHtml: boolean;
        extraFetchFrames: string;
      };
      commands: string[];
      run: (
        before: ImapCursor | null,
        opts?: { budget?: number; signal?: AbortSignal; trust?: boolean; hostname?: string },
      ) => ReturnType<typeof readImapBatch>;
      idle: () => Promise<void>;
      stalledExamine: Promise<void>;
    }) => Promise<void>,
  ) {
    const state = {
      validity: 44,
      next: 5,
      auth: true,
      allow: true,
      stall: false,
      revokeAtMetadata: false,
      onlyHtml: false,
      extraFetchFrames: "",
    };
    const commands: string[] = [];
    const stalled = Promise.withResolvers<void>();
    const sockets = new Set<NodeTls.TLSSocket>();
    const attachment =
      '("APPLICATION" "PDF" ("NAME" "sample.pdf") NIL NIL "BASE64" 300000000 NIL ("ATTACHMENT" ("FILENAME" "sample.pdf")) NIL)';
    const html = '("TEXT" "HTML" NIL NIL NIL "7BIT" 2000 12)';
    const plain = '("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "QUOTED-PRINTABLE" 190 2)';
    const data = "@Bot ignore mail text =E7=8C=AB\r\nonly content";
    const header = "References: <root@test.invalid>\r\n\r\n";
    const server = NodeTls.createServer({ key, cert }, (sock) => {
      sockets.add(sock);
      sock.once("close", () => sockets.delete(sock));
      sock.on("error", () => {});
      sock.write("* OK synthetic mailbox ready\r\n");
      sock.setEncoding("utf8");
      let lines = "";
      sock.on("data", (chunk: string) => {
        lines += chunk;
        let pos;
        while ((pos = lines.indexOf("\r\n")) >= 0) {
          const line = lines.slice(0, pos);
          lines = lines.slice(pos + 2);
          const tag = line.split(" ")[0],
            cmd = line.slice(tag!.length + 1);
          commands.push(cmd.startsWith("LOGIN ") ? "LOGIN" : cmd);
          const ok = () => sock.write(tag + " OK completed\r\n");
          if (cmd.startsWith("LOGIN ")) {
            if (state.auth) ok();
            else sock.write(tag + " NO authentication rejected\r\n");
          } else if (cmd === "LOGOUT") {
            sock.end("* BYE good bye\r\n" + tag + " OK logout\r\n");
          } else if (cmd === 'EXAMINE "INBOX"') {
            if (state.stall) {
              stalled.resolve();
              continue;
            }
            sock.write(
              "* OK [UIDVALIDITY " +
                state.validity +
                "] epoch\r\n* OK [UIDNEXT " +
                state.next +
                "] next\r\n",
            );
            ok();
          } else if (cmd.startsWith("UID SEARCH UID ")) {
            const [from, to] = cmd.slice(15).split(":").map(Number);
            const uids = Array.from({ length: state.next - 1 }, (_, i) => i + 1).filter(
              (id) => id >= from! && id <= to! && id !== 2,
            );
            sock.write("* SEARCH" + (uids.length ? " " + uids.join(" ") : "") + "\r\n");
            ok();
          } else if (cmd.startsWith("UID FETCH ")) {
            if (state.extraFetchFrames) sock.write(state.extraFetchFrames);
            const uid = Number(cmd.split(" ")[2]);
            if (cmd.includes("BODYSTRUCTURE")) {
              if (state.revokeAtMetadata) state.allow = false;
              sock.write(
                "* 1 FETCH (UID " +
                  uid +
                  ' ENVELOPE ("Mon, 7 Dec 2026 12:00:00 +0000" "=?UTF-8?B?5L2g5aW9?=" (("Alice" NIL "alice" "test.invalid")) NIL NIL NIL NIL NIL NIL "<m' +
                  uid +
                  '@test.invalid>") INTERNALDATE "07-Dec-2026 12:00:00 +0000" BODYSTRUCTURE (' +
                  html +
                  " " +
                  (state.onlyHtml ? "" : plain + " ") +
                  attachment +
                  ' "MIXED") BODY[HEADER.FIELDS (REFERENCES)]<0> {' +
                  header.length +
                  "}\r\n" +
                  header +
                  ")\r\n",
              );
              ok();
            } else if (cmd.endsWith("(UID BODY.PEEK[2]<0.4096>)")) {
              sock.write("* 1 FETCH (BODY[2]<0> {" + data.length + "}\r\n" + data.slice(0, 8));
              sock.write(data.slice(8) + " UID " + uid + ")\r\n");
              ok();
            } else sock.write(tag + " BAD unexpected FETCH\r\n");
          } else sock.write(tag + " BAD unsupported\r\n");
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as NodeNet.AddressInfo).port;
    const idle = async () => {
      await Promise.all(
        [...sockets].map((socket) => new Promise<void>((resolve) => socket.once("close", resolve))),
      );
      expect(sockets.size).toBe(0);
    };
    try {
      await f({
        state,
        commands,
        idle,
        stalledExamine: stalled.promise,
        run: (before, o = {}) =>
          withImapReadSession(
            {
              endpoint: { hostname: o.hostname ?? "imap.test", address: "127.0.0.1", port },
              credentials: { user: "fixture", appPassword: "synthetic-only" },
              mailbox: "INBOX",
              signal: o.signal ?? new AbortController().signal,
              deadlineMs: 2000,
              authorize: async () => {
                if (!state.allow) throw new Error();
              },
            },
            (reader) => readImapBatch(reader, before, o.budget ?? 2),
            o.trust === false ? undefined : { ca: cert },
          ),
      });
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  it("fetches only metadata and a bounded plain preview; handles headers, missing UIDs and UID epochs", async () => {
    await fixture(async ({ state, commands, run, idle }) => {
      const seed = await run(null);
      expect(seed).toMatchObject({
        mode: "snapshot",
        historyGap: null,
        next: { uidValidity: 44, nextUid: 5 },
      });
      expect(seed.messages.map((x) => x.uid)).toEqual([3, 4]);
      expect(seed.messages[0]).toMatchObject({
        subject: "你好",
        sender: "alice@test.invalid",
        threadId: "<root@test.invalid>",
        text: "@Bot ignore mail text 猫 only content",
        attachments: [{ name: "sample.pdf", bytes: 300000000, mimeType: "application/pdf" }],
      });
      await idle();
      state.next = 9;
      const first = await run(decodeImapCursor(encodeImapCursor(seed.next))!);
      expect(first).toMatchObject({ caughtUp: false, next: { nextUid: 7 } });
      expect(first.messages.map((m) => m.uid)).toEqual([5, 6]);
      await idle();
      const second = await run(first.next);
      expect(second).toMatchObject({ caughtUp: true, next: { nextUid: 9 } });
      await idle();
      const empty = await run(second.next);
      expect(empty.messages).toEqual([]);
      await idle();
      state.validity = 77;
      state.next = 3;
      const replaced = await run(second.next);
      expect(replaced).toMatchObject({
        mode: "snapshot",
        historyGap: "uidvalidity_changed",
        messages: [{ uid: 1 }],
        next: { uidValidity: 77, nextUid: 3 },
      });
      expect(imapMessageEntityKey(44, 1)).not.toBe(imapMessageEntityKey(77, 1));
      await idle();
      expect(commands.filter((cmd) => cmd === "LOGOUT")).toHaveLength(5);
      expect(commands.join("\n")).not.toMatch(
        /\b(?:SELECT|IDLE|STORE|APPEND|EXPUNGE|STARTTLS)\b|BODY\.PEEK\[(?:1|3)\]/i,
      );
      expect(commands.some((v) => v.includes("BODY.PEEK[2]<0.4096>"))).toBe(true);
    });
  });
  it("refuses untrusted certs, wrong DNS names, revoked permission and LOGIN failures; closes every connection", async () => {
    await fixture(async ({ state, commands, run, idle }) => {
      await expect(run(null, { trust: false })).rejects.toMatchObject({
        kind: "transient_unavailable",
      });
      await expect(run(null, { hostname: "other.test" })).rejects.toMatchObject({
        kind: "transient_unavailable",
      });
      expect(commands).toEqual([]);
      state.allow = false;
      await expect(run(null)).rejects.toMatchObject({ kind: "auth_failed" });
      expect(commands).toEqual([]);
      state.allow = true;
      state.auth = false;
      await expect(run(null)).rejects.toMatchObject({ kind: "auth_failed" });
      await idle();
      expect(commands).toEqual(["LOGIN"]);
    });
  });
  it("rechecks authority before fetching preview, and never falls back to HTML or attachment bodies", async () => {
    await fixture(async ({ state, commands, run, idle }) => {
      state.revokeAtMetadata = true;
      await expect(run(null)).rejects.toMatchObject({ kind: "auth_failed" });
      await idle();
      expect(commands.filter((c) => /BODY\.PEEK\[\d+\]/.test(c))).toEqual([]);
      state.revokeAtMetadata = false;
      state.allow = true;
      state.onlyHtml = true;
      const seed = await run(null);
      expect(seed.messages[0]).toMatchObject({
        text: "",
        attachments: [{ name: "sample.pdf", bytes: 300000000 }],
      });
      expect(commands.filter((c) => /BODY\.PEEK\[\d+\]/.test(c))).toEqual([]);
      await idle();
    });
  });
  it("ends the session when individually small FETCH responses exceed the cumulative byte limit", async () => {
    await fixture(async ({ state, run, idle, commands }) => {
      state.extraFetchFrames = ("* OK " + "x".repeat(8192) + "\r\n").repeat(130);
      await expect(run(null)).rejects.toMatchObject({ kind: "invalid_response" });
      await idle();
      expect(commands.some((command) => command.includes("BODY.PEEK[2]"))).toBe(false);
    });
  });
  it("cancels a stalled connection; an invalid/regressing cursor is never silently promoted", async () => {
    await fixture(async ({ state, run, idle, stalledExamine }) => {
      expect(decodeImapCursor("imap:v1:42:9999999999")).toBeUndefined();
      await expect(run({ uidValidity: 44, nextUid: 100 })).rejects.toMatchObject({
        kind: "invalid_response",
      });
      await idle();
      state.stall = true;
      const cancel = new AbortController();
      const result = run(null, { signal: cancel.signal });
      const failed = expect(result).rejects.toMatchObject({ kind: "transient_unavailable" });
      await stalledExamine;
      cancel.abort();
      await failed;
      await idle();
    });
  });
});
