import { ErrorCode } from "@exodus/contracts";
import { initProfile } from "./profile/init.js";
import { resolveProfileDir } from "./profile/resolve.js";
import { profilePaths } from "./profile/paths.js";
import { writeGlobalStop, clearGlobalStop, readGlobalStop } from "./stop-state/global-stop.js";
import { formatDoctorReport, runDoctor } from "./doctor/run-doctor.js";

function usage(): never {
  process.stderr.write(
    `usage:
  exodus-runtime-cli init --profile <dir>
  exodus-runtime-cli doctor [--profile <dir>]
  exodus-runtime-cli stop --profile <dir> [--reason <text>]
  exodus-runtime-cli clear-stop --profile <dir>
`,
  );
  process.exit(2);
}

function argValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  return undefined;
}

const argv = process.argv.slice(2);
const cmd = argv[0];
if (!cmd) usage();

const profile = argValue(argv, "--profile");

if (cmd === "init") {
  const target = profile ?? argv[1];
  if (!target || target.startsWith("-")) {
    process.stderr.write("init requires --profile <dir>\n");
    process.exit(2);
  }
  const result = initProfile(target);
  if (!result.ok) {
    process.stderr.write(`init failed [${result.code}]: ${result.detail}\n`);
    process.exit(1);
  }
  process.stdout.write(`initialized profile at ${result.profileDir}\n`);
  process.exit(0);
}

if (cmd === "doctor") {
  const report = runDoctor(profile);
  process.stdout.write(formatDoctorReport(report));
  process.exit(report.ok ? 0 : 1);
}

if (cmd === "stop") {
  const resolved = resolveProfileDir(profile);
  if (!resolved.ok) {
    process.stderr.write(`stop failed [${resolved.code}]: ${resolved.detail}\n`);
    process.exit(1);
  }
  const reason = argValue(argv, "--reason") ?? "cli-stop";
  const paths = profilePaths(resolved.profileDir);
  const written = writeGlobalStop(paths.globalStop, reason);
  if (!written.ok) {
    process.stderr.write(`stop failed [${written.code}]: ${written.detail}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `global stop written at ${paths.globalStop} (${written.doc.at}: ${written.doc.reason})\n`,
  );
  process.exit(0);
}

if (cmd === "clear-stop") {
  const resolved = resolveProfileDir(profile);
  if (!resolved.ok) {
    process.stderr.write(`clear-stop failed [${resolved.code}]: ${resolved.detail}\n`);
    process.exit(1);
  }
  const paths = profilePaths(resolved.profileDir);
  const cleared = clearGlobalStop(paths.globalStop);
  if (!cleared.ok) {
    process.stderr.write(`clear-stop failed [${cleared.code}]: ${cleared.detail}\n`);
    process.exit(1);
  }
  const after = readGlobalStop(paths.globalStop);
  process.stdout.write(
    after.stopped
      ? `clear-stop incomplete; still stopped\n`
      : `global stop cleared at ${paths.globalStop}\n`,
  );
  process.exit(after.stopped ? 1 : 0);
}

process.stderr.write(`unknown command: ${cmd}\n`);
usage();
