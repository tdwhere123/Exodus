import * as NodeFS from "node:fs";

const allowedCodes = new Set([
  "EACCES",
  "EADDRINUSE",
  "EADDRNOTAVAIL",
  "ECONNREFUSED",
  "EEXIST",
  "EINVAL",
  "EIO",
  "ENOENT",
  "ENOSPC",
  "ENOTDIR",
  "EPERM",
  "ETIMEDOUT",
  "ERR_ASSERTION",
  "ERR_DLOPEN_FAILED",
  "ERR_INVALID_ARG_TYPE",
  "ERR_MODULE_NOT_FOUND",
  "ERR_SQLITE_ERROR",
  "MODULE_NOT_FOUND",
]);

// Numeric diagnostics only, no file names, command arguments, exception
// messages, locators, fixture request data, or native stack output.
export function windowsJourneyFailure(error) {
  const category = allowedCodes.has(error?.code)
    ? error.code
    : error?.name === "TimeoutError"
      ? "timeout"
      : error?.name === "SyntaxError"
        ? "syntax"
        : "unexpected";
  const errno =
    Number.isInteger(error?.errno) && error.errno >= -0x80000000 && error.errno <= 0xffffffff
      ? error.errno
      : "none";
  return `category=${category} errno=${errno}`;
}

const stages = new Set([
  "standard-user-token",
  "standard-user-token-platform",
  "standard-user-token-platform-arch",
  "standard-user-token-system-root",
  "standard-user-token-work-path",
  "standard-user-token-work-realpath",
  "standard-user-token-product-pin",
  "standard-user-token-expected-sid",
  "standard-user-token-whoami-user",
  "standard-user-token-actual-sid",
  "standard-user-token-whoami-groups",
  "standard-user-token-users-group",
  "standard-user-token-interactive-group",
  "standard-user-token-medium-integrity",
  "standard-user-token-forbidden-group",
  "windows-supervisor-gate",
  "windows-supervisor-probe",
  "windows-interactive-session-query",
  "windows-interactive-session-owner",
  "windows-interactive-session-nonzero",
  "windows-production-renderer",
  "windows-renderer-os-sandbox",
  "windows-nsis-clean-target",
  "windows-nsis-per-user-install",
  "windows-nsis-installed-executable",
  "windows-nsis-installed-server",
  "windows-nsis-native-payload",
  "windows-fixture-profile",
  "windows-fixture-playwright",
  "windows-fixture-http-module",
  "windows-fixture-loopback",
  "windows-fixture-config",
  "windows-installed-launch",
  "windows-packaged-identity",
  "windows-installed-profile",
  "windows-installed-revision",
  "windows-installed-launcher-owner",
  "windows-installed-browser-owner",
  "windows-native-owned-host",
  "windows-native-host-origin",
  "windows-native-host-process",
  "windows-installed-window",
  "windows-normal-browser-watch",
  "windows-normal-quit",
  "windows-normal-browser-exit",
  "windows-normal-launcher-exit",
  "windows-owned-host-exit",
  "windows-seed-unbound-main",
  "windows-open-first-bot",
  "windows-first-send-fill",
  "windows-first-send-click",
  "windows-first-user-projection",
  "windows-first-reply",
  "windows-first-tool-card",
  "windows-first-model-receipt",
  "windows-first-history-receipt",
  "windows-reopen-bot",
  "windows-reopen-tool-card",
  "windows-persisted-reopen",
  "windows-normal-quit-complete",
  "windows-journey-cleanup",
  "windows-fixture-disposal",
  "windows-journey-complete",
]);

export const windowsJourneyPass =
  "PASS: Standard-user NSIS install, OS-sandboxed Windows renderer, restricted Pi first send, native Host quit and persisted reopen.";

const progress = /^WINDOWS_WITNESS_PROGRESS seq=([1-9][0-9]{0,5}) boot=([0-3]) stage=([a-z-]+)$/;
// Independently pin the eight tool calls and final reply in the supervisor.
const expectedRequests = 9;
const completed = `WINDOWS_WITNESS_COMPLETE boot=3 stage=windows-journey-complete fixtureRequests=${expectedRequests}`;
const childExit = /^WINDOWS_WITNESS_EXIT code=(-?[0-9]{1,10}) boot=([0-3]) stage=([a-z-]+)$/;
const failedStage = /^NOT_VERIFIED stage=([a-z-]+) fixtureRequests=([0-9]{1,6}|unknown)$/;
const failureFields =
  "category=(" +
  [...allowedCodes, "timeout", "syntax", "unexpected"].join("|") +
  ") errno=(none|-?[0-9]{1,10})";
const fatal = new RegExp(
  "^WINDOWS_WITNESS_FATAL origin=(uncaughtException|unhandledRejection) boot=([0-3]) stage=([a-z-]+) " +
    failureFields +
    "$",
);
const details = [
  /^WINDOWS_WITNESS_QUERY_FAILURE phase=(launch|open-process|birth|parent|session|owner|image|wait-identity|wait-exit|exit-code|response) category=(timeout|ENOENT|EACCES|EPERM|exit-failed|spawn-failed|native-query-failed|invalid-identity) code=-?[0-9]{1,10}$/,
  /^WINDOWS_WITNESS_OWNERSHIP_FAILURE role=(launcher|browser|host) check=(observed|pid|parent|sid|session|image|reported-image|birth)$/,
  new RegExp("^WINDOWS_WITNESS_FAILURE " + failureFields + "$"),
];
const tokenShape =
  /^WINDOWS_WITNESS_TOKEN_SHAPE users=(true|false) interactive=(true|false) medium=(true|false) forbidden=(true|false)$/;
const nsis =
  /^WINDOWS_WITNESS_NSIS_RESULT outcome=(ok|timeout|access-denied|not-found|spawn-error|signal|exit) status=(none|-?[0-9]{1,10}) errno=(none|-?[0-9]{1,10}) elapsedMs=[0-9]{1,6}$/;
const fixtureReady = "WINDOWS_WITNESS_FIXTURE preflight=ready";
const boundedCode = (n) => Number.isInteger(n) && n >= -0x80000000 && n <= 0xffffffff;
const write = (fd, line) => NodeFS.writeSync(fd, line + "\n");

// Diagnostic listeners observe the default fatal/exit behavior, never recover it.
export function createWindowsJourneyReporter() {
  let stage = "standard-user-token";
  let boot = 0;
  let seq = 0;
  const emit = (line) => write(2, line);
  function enter(next, nextBoot = boot) {
    if (!stages.has(next) || !Number.isInteger(nextBoot) || nextBoot < boot || nextBoot > 3)
      throw new Error("Invalid witness stage");
    if (seq > 0 && next === stage && nextBoot === boot) return;
    stage = next;
    boot = nextBoot;
    emit(`WINDOWS_WITNESS_PROGRESS seq=${++seq} boot=${boot} stage=${stage}`);
  }
  enter(stage);
  process.on("uncaughtExceptionMonitor", (error, origin) => {
    try {
      emit(
        `WINDOWS_WITNESS_FATAL origin=${origin} boot=${boot} stage=${stage} ${windowsJourneyFailure(error)}`,
      );
    } catch {
      // A broken diagnostic stream must not replace the original fatal outcome.
    }
  });
  process.on("exit", (code) => {
    try {
      emit(`WINDOWS_WITNESS_EXIT code=${code} boot=${boot} stage=${stage}`);
    } catch {
      // The parent requires the exit receipt even when the OS exit is zero.
    }
  });
  return {
    enter,
    emit,
    fail(error, requests) {
      const count =
        Number.isInteger(requests) && requests >= 0 && requests <= 999999 ? requests : "unknown";
      emit(`WINDOWS_WITNESS_FAILURE ${windowsJourneyFailure(error)}`);
      emit(`NOT_VERIFIED stage=${stage} fixtureRequests=${count}`);
      process.exitCode = 1;
    },
    complete(requests) {
      if (
        process.exitCode ||
        boot !== 3 ||
        stage !== "windows-journey-complete" ||
        requests !== expectedRequests
      )
        throw new Error("Incomplete installed journey");
      emit(completed);
      write(1, windowsJourneyPass);
    },
  };
}

// Parse only fixed, bounded records. Other child output (including fatal stacks,
// exception messages, paths and model data) is never replayed in the Actions log.
export function parseWindowsJourneyReceipt(stdout, stderr, nativeExit) {
  if (!["timeout", "unknown"].includes(nativeExit) && !boundedCode(nativeExit))
    throw new Error("Invalid child exit");
  const records = [];
  const diagnostic = (line) => {
    if (records.length < 32) records.push(line);
    else invalid = true;
  };
  const checkpoints = [];
  const exits = [];
  let completions = 0;
  let failed = 0;
  let invalid = false;
  let tokens = 0;
  let installs = 0;
  let fixtures = 0;
  let tokenOK = false;
  let installOK = false;
  let last;
  for (const line of stderr.split(/\r?\n/)) {
    let match;
    if ((match = progress.exec(line))) {
      if (exits.length || completions) invalid = true;
      const [, sequence, b, stage] = match;
      if (
        !stages.has(stage) ||
        +sequence !== (last?.sequence ?? 0) + 1 ||
        +b < (last?.boot ?? 0) ||
        +b > (last?.boot ?? 0) + 1 ||
        (+b > (last?.boot ?? 0) && stage !== "windows-installed-launch") ||
        (!last && (+b !== 0 || stage !== "standard-user-token"))
      )
        invalid = true;
      else {
        last = { sequence: +sequence, boot: +b, stage };
        checkpoints.push(`${b}:${stage}`);
      }
    } else if ((match = childExit.exec(line)) && stages.has(match[3]) && boundedCode(+match[1])) {
      if (last?.stage !== match[3] || last.boot !== +match[2]) invalid = true;
      exits.push({ code: +match[1], boot: +match[2], stage: match[3] });
    } else if (line === completed) {
      completions++;
      if (exits.length || last?.stage !== "windows-journey-complete" || last.boot !== 3)
        invalid = true;
    } else if ((match = failedStage.exec(line)) && stages.has(match[1])) {
      failed++;
      diagnostic(line);
      if (last?.stage !== match[1]) invalid = true;
    } else if ((match = fatal.exec(line)) && stages.has(match[3])) {
      failed++;
      diagnostic(line);
      if (last?.stage !== match[3] || last.boot !== +match[2]) invalid = true;
    } else if (tokenShape.test(line)) {
      if (last?.stage !== "standard-user-token-whoami-groups" || last.boot !== 0) invalid = true;
      tokens++;
      tokenOK =
        line ===
        "WINDOWS_WITNESS_TOKEN_SHAPE users=true interactive=true medium=true forbidden=false";
      diagnostic(line);
    } else if (nsis.test(line)) {
      if (last?.stage !== "windows-nsis-per-user-install" || last.boot !== 0) invalid = true;
      installs++;
      installOK = /^WINDOWS_WITNESS_NSIS_RESULT outcome=ok status=0 errno=none /.test(line);
      diagnostic(line);
    } else if (line === fixtureReady) {
      if (last?.stage !== "windows-fixture-config" || last.boot !== 0) invalid = true;
      fixtures++;
      diagnostic(line);
    } else if (details.some((pattern) => pattern.test(line))) {
      failed++;
      diagnostic(line);
    } else if (/^(?:WINDOWS_WITNESS_|NOT_VERIFIED)/.test(line)) {
      invalid = true;
    }
  }
  const passMarkers = stdout.split(/\r?\n/).filter((line) => line === windowsJourneyPass).length;
  // Require all three completed native quits, the first model/history receipts,
  // persisted reopen and cleanup, in that order on the correct boot.
  const bootChecks = (boot) =>
    [
      "windows-installed-launch",
      "windows-installed-launcher-owner",
      "windows-installed-browser-owner",
      "windows-native-host-process",
      "windows-renderer-os-sandbox",
    ].map((stage) => `${boot}:${stage}`);
  const quitChecks = (boot) =>
    [
      "windows-normal-browser-watch",
      "windows-normal-quit",
      "windows-normal-browser-exit",
      "windows-normal-launcher-exit",
      "windows-owned-host-exit",
      "windows-normal-quit-complete",
    ].map((stage) => `${boot}:${stage}`);
  const milestones = [
    "0:windows-supervisor-gate",
    "0:windows-nsis-native-payload",
    ...bootChecks(1),
    ...quitChecks(1),
    "1:windows-seed-unbound-main",
    ...bootChecks(2),
    "2:windows-first-tool-card",
    "2:windows-first-model-receipt",
    "2:windows-first-history-receipt",
    ...quitChecks(2),
    ...bootChecks(3),
    "3:windows-reopen-tool-card",
    "3:windows-persisted-reopen",
    ...quitChecks(3),
    "3:windows-fixture-disposal",
    "3:windows-journey-complete",
  ];
  let cursor = -1;
  const ordered = milestones.every((mark) => {
    cursor = checkpoints.indexOf(mark, cursor + 1);
    return cursor >= 0;
  });
  const exit = exits[0];
  const ok =
    nativeExit === 0 &&
    !invalid &&
    failed === 0 &&
    tokens === 1 &&
    tokenOK &&
    installs === 1 &&
    installOK &&
    fixtures === 1 &&
    ordered &&
    completions === 1 &&
    passMarkers === 1 &&
    exits.length === 1 &&
    exit.code === 0 &&
    exit.boot === 3 &&
    exit.stage === "windows-journey-complete" &&
    last?.boot === 3 &&
    last.stage === exit.stage;
  // Output only after parsing; retain the last entered stage and actual OS exit.
  if (last)
    records.push(`WINDOWS_WITNESS_LAST stage=${last.stage} boot=${last.boot} seq=${last.sequence}`);
  records.push(
    `WINDOWS_WITNESS_CHILD_RESULT code=${nativeExit} outcome=${ok ? "verified" : nativeExit === "timeout" ? "timeout" : "failed"}`,
  );
  if (!ok) {
    if (!failed)
      records.push(
        `NOT_VERIFIED stage=${last?.stage ?? "windows-standard-user-receipt"} fixtureRequests=unknown`,
      );
    const category =
      nativeExit === "timeout"
        ? "timeout"
        : invalid || completions > 1 || passMarkers > 1 || exits.length > 1
          ? "invalid-receipt"
          : failed
            ? "reported-failure"
            : nativeExit === "unknown"
              ? "exit-unavailable"
              : nativeExit !== 0
                ? "child-exit"
                : "incomplete-receipt";
    records.push(`WINDOWS_WITNESS_REASON stage=windows-standard-user-receipt category=${category}`);
  }
  return { ok, records };
}

function readLog(path) {
  const entry = NodeFS.lstatSync(path);
  if (!entry.isFile() || entry.size > 4 * 1024 * 1024) throw new Error("Invalid witness log");
  return NodeFS.readFileSync(path, "utf8");
}

if (import.meta.main) {
  try {
    const [, , out, err, code] = process.argv;
    if (
      !["timeout", "unknown"].includes(code) &&
      (!/^-?[0-9]{1,10}$/.test(code) || !boundedCode(Number(code)))
    )
      throw new Error("Invalid child exit");
    const receipt = parseWindowsJourneyReceipt(
      readLog(out),
      readLog(err),
      ["timeout", "unknown"].includes(code) ? code : Number(code),
    );
    for (const line of receipt.records) write(1, line);
    process.exitCode = receipt.ok ? 0 : 1;
  } catch {
    write(1, "NOT_VERIFIED stage=windows-standard-user-receipt fixtureRequests=unknown");
    write(
      1,
      "WINDOWS_WITNESS_REASON stage=windows-standard-user-receipt category=unreadable-receipt",
    );
    process.exitCode = 2;
  }
}
