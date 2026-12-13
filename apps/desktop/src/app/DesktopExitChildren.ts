// @effect-diagnostics nodeBuiltinImport:off - Runs synchronously in the process "exit" event, where nothing async completes.
import * as NodeFS from "node:fs";

// Matches the backend's quit budget: SIGTERM, 5 s grace, SIGKILL, 1 s wait.
const TERMINATE_GRACE_MS = 5_000;
const KILL_WAIT_MS = 1_000;

type Child = { readonly pid: number; readonly startTime: string };

const readProc = (path: string): string | undefined => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const readChild = (pid: number): Child | undefined => {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return undefined;
  const stat = readProc(`/proc/${pid}/stat`);
  if (!stat?.startsWith(`${pid} (`)) return undefined;
  // The command may include spaces and ')'. Fields after it start at 3 (state); starttime is 22.
  const end = stat.lastIndexOf(") ");
  if (end === -1) return undefined;
  const fields = stat.slice(end + 2).split(" ");
  const startTime = fields[19];
  if (
    fields[1] !== String(process.pid) ||
    fields[0] === "Z" ||
    fields[0] === "X" ||
    !startTime ||
    !/^\d+$/.test(startTime)
  ) {
    return undefined;
  }
  return { pid, startTime };
};

const children = (): Child[] => {
  try {
    // Some kernels omit CONFIG_PROC_CHILDREN. Only fall back when the leader's file is absent.
    const tasks = "/proc/self/task";
    if (!NodeFS.existsSync(tasks)) return [];
    const hasChildren = NodeFS.statSync(`${tasks}/${process.pid}/children`, {
      throwIfNoEntry: false,
    });
    // Chromium also launches helpers from its own threads.
    const candidates = hasChildren
      ? NodeFS.readdirSync(tasks).flatMap((task) =>
          (readProc(`${tasks}/${task}/children`) ?? "").split(/\s+/),
        )
      : NodeFS.readdirSync("/proc");
    const owned: Child[] = [];
    for (const name of new Set(candidates)) {
      if (!/^\d+$/.test(name)) continue;
      const child = readChild(Number(name));
      if (child) owned.push(child);
    }
    return owned;
  } catch {
    return [];
  }
};

// A zygote rewrites its argv into one space-separated title.
const isZygote = ({ pid }: Child): boolean =>
  (readProc(`/proc/${pid}/cmdline`) ?? "")
    .replaceAll("\0", " ")
    .split(" ")
    .includes("--type=zygote");

const isSameChild = (child: Child): boolean => readChild(child.pid)?.startTime === child.startTime;

const signal = (targets: ReadonlyArray<Child>, name: NodeJS.Signals) => {
  for (const child of targets) {
    if (!isSameChild(child)) continue;
    try {
      process.kill(child.pid, name);
    } catch {}
  }
};

const waitUntilStopped = (targets: ReadonlyArray<Child>, maxMs: number): ReadonlyArray<Child> => {
  const tick = new Int32Array(new SharedArrayBuffer(4));
  let running = targets.filter(isSameChild);
  for (let waited = 0; waited < maxMs && running.length > 0; waited += 10) {
    Atomics.wait(tick, 0, 0, 10);
    running = running.filter(isSameChild);
  }
  return running;
};

/**
 * Stops the main process's children while it is still alive. On an AppImage the image unmounts
 * as soon as main exits, so children left running then die with SIGBUS. Linux only (/proc).
 * Returns the pids that needed SIGKILL.
 */
export const stopChildProcessesBeforeExit = (): ReadonlyArray<number> => {
  const targets = children();
  signal(targets, "SIGTERM");
  const survivors = waitUntilStopped(targets, TERMINATE_GRACE_MS);
  signal(survivors, "SIGKILL");
  waitUntilStopped(survivors, KILL_WAIT_MS);
  return survivors.map(({ pid }) => pid);
};

/**
 * Chromium's zygotes exit only after main does, so on an AppImage they outlive the mount even on
 * an orderly quit. Kills them while main still holds the image mounted. Linux only (/proc).
 */
export const stopZygotesBeforeExit = (): void => {
  const zygotes = children().filter(isZygote);
  signal(zygotes, "SIGKILL");
  waitUntilStopped(zygotes, KILL_WAIT_MS);
};
