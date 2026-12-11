// Read-only Linux witness. Call only for an owned host and its authorized terminal metadata.
import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";

const sameTarget = (a, b) => a.threadId === b.threadId && a.terminalId === b.terminalId;
const requireProof = (ok, reason) => {
  if (!ok) throw Error(reason);
};
export async function readProcessStat(pid) {
  requireProof(Number.isSafeInteger(pid) && pid > 0, "Invalid process identity");
  let raw;
  try {
    raw = await NodeFSP.readFile("/proc/" + pid + "/stat", "utf8");
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ESRCH") return null;
    throw e;
  }
  const close = raw.lastIndexOf(") ");
  const fields = raw.slice(close + 2).split(" ");
  const pp = Number(fields[1]),
    tty = Number(fields[4]),
    start = fields[19];
  requireProof(
    close >= 0 && Number.isSafeInteger(pp) && Number.isSafeInteger(tty) && /^\d+$/.test(start),
    "Malformed process stat",
  );
  return { ppid: pp, tty, start, state: fields[0] };
}
const live = (p) => p != null && !["Z", "X", "x"].includes(p.state);
async function owned(host, pid, read) {
  requireProof(Number.isSafeInteger(pid) && pid > 0 && pid !== host.pid, "Invalid terminal PID");
  const chain = new Map();
  for (let next = pid; next > 0 && chain.size < 128 && !chain.has(next);) {
    const node = await read(next);
    requireProof(live(node), "Terminal owner disappeared or is inactive");
    chain.set(next, node);
    if (next === host.pid) break;
    next = node.ppid;
  }
  requireProof(
    chain.get(host.pid)?.start === host.start,
    "Terminal is not owned by this host instance",
  );
  // No permission cache; deny a process swap/reparent during the walk.
  for (const [id, before] of chain) {
    const after = await read(id);
    requireProof(
      live(after) && after.start === before.start && after.ppid === before.ppid,
      "Terminal process identity changed",
    );
  }
  return chain.get(pid);
}
export async function capturePair(host, targets, frame, read = readProcessStat) {
  requireProof(
    targets.length === 2 &&
      targets.every((t) => t.threadId && t.terminalId) &&
      targets[0].threadId !== targets[1].threadId &&
      targets[0].terminalId !== targets[1].terminalId,
    "Two different rendered thread/terminal targets required",
  );
  requireProof(frame?.type === "snapshot", "One current metadata snapshot required");
  const rows = targets.map((t) => {
    const matches = frame.terminals.filter((r) => sameTarget(t, r));
    requireProof(
      matches.length === 1 && matches[0].status === "running",
      "Both exact terminals must be running",
    );
    return matches[0];
  });
  requireProof(rows[0].pid !== rows[1].pid, "Duplicate terminal PID");
  const pair = await Promise.all(
    rows.map(async (r) => {
      const n = await owned(host, r.pid, read);
      requireProof(n.tty !== 0, "No controlling TTY");
      return {
        threadId: r.threadId,
        terminalId: r.terminalId,
        pid: r.pid,
        start: n.start,
        tty: n.tty,
      };
    }),
  );
  requireProof(pair[0].tty !== pair[1].tty, "Duplicate controlling TTY");
  // Revalidate A after B's capture: kernel start identity cannot return after original process exits.
  for (const p of pair) {
    const now = await read(p.pid);
    requireProof(
      live(now) && now.start === p.start && now.tty === p.tty,
      "No overlapping live pair",
    );
  }
  return pair;
}
export async function confirmExit(host, ended, event, stillLive, read = readProcessStat) {
  const record =
    event?.type === "remove"
      ? event
      : event?.type === "upsert" && event.terminal.status === "exited"
        ? event.terminal
        : null;
  requireProof(record && sameTarget(ended, record), "No authorized exit receipt for target");
  const now = await read(ended.pid);
  requireProof(now == null || now.start !== ended.start, "Original terminal PID still present");
  const owner = await read(host.pid);
  requireProof(live(owner) && owner.start === host.start, "Host lost during terminal exit");
  if (stillLive) {
    const other = await owned(host, stillLive.pid, read);
    requireProof(
      other.start === stillLive.start && other.tty === stillLive.tty,
      "Neighbor terminal changed",
    );
  }
}

// Bind this server's start identity to the desktop that the benchmark actually launched.
export async function requireOwnedHost(desktop, host, read = readProcessStat) {
  const current = await owned(desktop, host.pid, read);
  requireProof(current.start === host.start, "The fixture host was replaced");
}
export function requireMainReceipts(spec, rows) {
  requireProof(
    rows.length === 4 && spec.conversations.length === 4,
    "Four confirmed Main histories required",
  );
  for (const key of ["botId", "conversationId", "threadId", "messageId"]) {
    requireProof(
      rows.every((r) => typeof r[key] === "string" && r[key].length > 0) &&
        new Set(rows.map((r) => r[key])).size === 4,
      "Non-distinct persisted Main histories",
    );
  }
  for (const [i, r] of rows.entries()) {
    requireProof(
      r.answer === spec.conversations[i].markerText &&
        Number.isSafeInteger(r.committedSequence) &&
        r.committedSequence > 0 &&
        Number.isSafeInteger(r.snapshotSequence) &&
        r.snapshotSequence >= r.committedSequence,
      "Visible marker does not match the verified durable reply",
    );
  }
}
const terminalEnded = (f, t) =>
  f?.type === "remove"
    ? sameTarget(t, f)
    : f?.type === "upsert" && f.terminal?.status === "exited" && sameTarget(t, f.terminal);
// Observe only same-origin loopback sockets on the selected app page. An older socket
// can predate instrumentation; unknown or ambiguous coverage is never "no request".
export function observeTerminalCloseSockets(context) {
  const pages = new Map();
  let current = null;
  const pending = new Map();
  const counters = () => ({ matching: 0, other: 0, success: 0, denied: 0, rejected: 0 });
  const increment = (row, key) => {
    row[key] = Math.min(8, row[key] + 1);
  };
  const eventFor = (socket, payload, incoming) => {
    const armed = current;
    if (
      !armed ||
      !armed.sockets.has(socket) ||
      typeof payload !== "string" ||
      payload.length > 262144
    )
      return;
    let decoded;
    try {
      decoded = JSON.parse(payload);
    } catch {
      return;
    }
    for (const frame of Array.isArray(decoded) ? decoded : [decoded]) {
      if (!incoming && frame?._tag === "Request" && frame.tag === "terminal.close") {
        if (!sameTarget(armed.target, frame.payload ?? {})) {
          increment(armed.counts, "other");
          continue;
        }
        increment(armed.counts, "matching");
        if (!["string", "number"].includes(typeof frame.id) || String(frame.id).length > 32)
          continue;
        let byId = pending.get(socket);
        if (!byId && pending.size < 8) pending.set(socket, (byId = new Set()));
        if (byId && byId.size < 8) byId.add(String(frame.id));
      } else if (
        incoming &&
        frame?._tag === "Exit" &&
        pending.get(socket)?.delete(String(frame.requestId))
      ) {
        const exit = frame.exit;
        if (exit?._tag === "Success") increment(armed.counts, "success");
        else if (
          exit?._tag === "Failure" &&
          Array.isArray(exit.cause) &&
          exit.cause.some(
            (cause) =>
              cause?._tag === "Fail" && cause.error?._tag === "EnvironmentAuthorizationError",
          )
        )
          increment(armed.counts, "denied");
        else increment(armed.counts, "rejected");
      }
    }
  };
  const watchPage = (page) => {
    if (pages.has(page) || pages.size >= 8) return;
    const sockets = new Map();
    const onSocket = (socket) => {
      let origin;
      try {
        const target = new NodeURL.URL(socket.url());
        const renderer = new NodeURL.URL(page.url());
        // Do not retain/query the URL, headers or registration credentials.
        if (
          target.protocol !== "ws:" ||
          !["127.0.0.1", "[::1]"].includes(target.hostname) ||
          target.pathname !== "/ws" ||
          target.username ||
          target.password ||
          renderer.protocol !== "exodus:" ||
          renderer.host !== "app" ||
          renderer.username ||
          renderer.password ||
          sockets.size >= 8
        )
          return;
        // The renderer has a separate custom origin from the owned loopback Host.
        // Do not retain any URL query or inspect frames before that Host is verified.
        origin = "http://" + target.host;
      } catch {
        return;
      }
      const sent = ({ payload }) => eventFor(socket, payload, false);
      const received = ({ payload }) => eventFor(socket, payload, true);
      const close = () => {
        if (current?.sockets.has(socket)) current.socketClosed = true;
        detach();
      };
      const detach = () => {
        socket.off("framesent", sent);
        socket.off("framereceived", received);
        socket.off("close", close);
        sockets.delete(socket);
      };
      sockets.set(socket, { origin, detach });
      socket.on("framesent", sent);
      socket.on("framereceived", received);
      socket.on("close", close);
      if (current?.page === page && current.origin === origin) current.sockets.add(socket);
    };
    page.on("websocket", onSocket);
    const onClose = () => detachPage(page);
    page.on("close", onClose);
    pages.set(page, { sockets, onSocket, onClose });
  };
  const detachPage = (page) => {
    const entry = pages.get(page);
    if (!entry) return;
    page.off("websocket", entry.onSocket);
    page.off("close", entry.onClose);
    for (const { detach } of entry.sockets.values()) detach();
    pages.delete(page);
  };
  context.on("page", watchPage);
  for (const page of context.pages()) watchPage(page);
  return {
    arm(page, verifiedOrigin, target) {
      pending.clear();
      const sockets = new Set();
      for (const [socket, known] of pages.get(page)?.sockets ?? []) {
        if (known.origin === verifiedOrigin) sockets.add(socket);
      }
      current = {
        page,
        origin: verifiedOrigin,
        sockets,
        target,
        counts: counters(),
        socketClosed: false,
      };
    },
    receipt() {
      return (
        current && {
          socketsObserved: Math.min(8, current.sockets.size),
          socketClosed: current.socketClosed,
          ...current.counts,
        }
      );
    },
    disarm() {
      current = null;
      pending.clear();
    },
    dispose() {
      current = null;
      pending.clear();
      context.off("page", watchPage);
      for (const page of pages.keys()) detachPage(page);
    },
  };
}

// Run on the caller's live authorized socket. Subscribing before clicking fences old removes;
// the initial snapshot must still show exactly the same running native process.
export function terminalFeed({ Effect: E, Stream: S, client }) {
  const source = () => client.subscribeTerminalMetadata({});
  const head = async (stream, note = () => {}) => {
    const value = await E.runPromise(stream.pipe(S.runHead, E.timeout("8 seconds"))).catch(
      (error) => {
        note(
          error?._tag === "TimeoutError" || error?.name === "TimeoutError"
            ? "timeout"
            : "stream_error",
        );
        throw error;
      },
    );
    if (value._tag === "None") note("stream_end");
    requireProof(value._tag === "Some", "Authorized terminal metadata stream ended");
    return value.value;
  };
  return {
    snapshot: async () => {
      const frame = await head(source());
      requireProof(
        frame.type === "snapshot" && !!frame.managerId,
        "Fresh manager snapshot required",
      );
      return frame;
    },
    waitForExit: (manager, target, click, step, evidence = {}) => {
      let acted = false;
      let phase = "snapshot";
      const start = performance.now();
      const finish = (outcome) => {
        evidence.outcome ??= outcome;
      };
      // One original stream, timeout and click. Attribute their failure to the last pending proof.
      return step(
        () => phase,
        () =>
          head(
            source().pipe(
              S.tap((frame) =>
                E.promise(async () => {
                  if (frame.type === "snapshot") {
                    if (acted) finish("second_snapshot");
                    requireProof(
                      !acted &&
                        frame.managerId === manager &&
                        frame.terminals.some(
                          (r) =>
                            sameTarget(target, r) && r.status === "running" && r.pid === target.pid,
                        ),
                      "Original terminal was not live in the same manager",
                    );
                    acted = true;
                    evidence.snapshot = true;
                    phase = "click";
                    await click();
                    evidence.click = true;
                    evidence.remainingMs = Math.max(
                      0,
                      Math.floor(8000 - (performance.now() - start)),
                    );
                    phase = "frame";
                  } else if (acted && terminalEnded(frame, target)) {
                    finish(frame.type === "remove" ? "remove" : "exited");
                  } else if (acted) {
                    evidence.otherFrames = Math.min(8, (evidence.otherFrames ?? 0) + 1);
                  }
                }),
              ),
              S.filter((frame) => acted && terminalEnded(frame, target)),
            ),
            finish,
          ),
      );
    },
  };
}
export async function waitForOriginalExit(
  pid,
  start,
  read = readProcessStat,
  signal = AbortSignal.timeout(3000),
) {
  // Wall time is only a hard upper bound. Never infer an exit from the timeout or a read failure.
  const { setTimeout: delay } = await import("node:timers/promises");
  for (;;) {
    signal.throwIfAborted();
    const p = await read(pid);
    if (!p || p.start !== start) return;
    await delay(20, undefined, { signal });
  }
}
