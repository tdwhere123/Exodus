// Both installed Windows lanes exercise the shipping NSIS path. Allow the
// same bounded cold-start/extraction budget as the larger WSL installer.
export const windowsNsisInstallTimeoutMs = 180_000;

const safeCode = (value) =>
  Number.isInteger(value) && value >= -0x80000000 && value <= 0xffffffff ? String(value) : "none";

// Never expose spawn args, paths, installer output, or the native error message.
export function windowsNsisResult(result) {
  const code = result.error?.code;
  const outcome = result.error
    ? code === "ETIMEDOUT"
      ? "timeout"
      : ["EACCES", "EPERM"].includes(code)
        ? "access-denied"
        : code === "ENOENT"
          ? "not-found"
          : "spawn-error"
    : result.signal
      ? "signal"
      : result.status === 0
        ? "ok"
        : "exit";
  return `outcome=${outcome} status=${safeCode(result.status)} errno=${safeCode(result.error?.errno)}`;
}
