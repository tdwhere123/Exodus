import * as NodeAssert from "node:assert/strict";

// Only these bounded fields may reach Actions logs. Never include native stderr,
// command lines, paths, SIDs, or the inherited runner environment in diagnostics.
export class WindowsProcessQueryError extends Error {
  constructor(phase, category, code = 0) {
    super(`phase=${phase} category=${category} code=${code}`);
    this.name = "WindowsProcessQueryError";
  }
}

const phases = new Set(["process", "owner", "serialize"]);
const categories = new Set([
  "ObjectNotFound",
  "PermissionDenied",
  "SecurityError",
  "ResourceUnavailable",
  "InvalidOperation",
  "InvalidData",
  "NotImplemented",
  "OperationTimeout",
]);

export function queryWindowsProcessIdentity(pid, inspectOwner, execute) {
  NodeAssert.ok(Number.isSafeInteger(pid) && pid > 0);
  NodeAssert.equal(typeof inspectOwner, "boolean");
  // The only interpolation is a checked numeric PID and a literal boolean choice.
  // The response distinguishes absent processes from failed queries (important at quit).
  const command = `
$ErrorActionPreference='Stop'; $phase='process'
try {
  $p=Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${pid}'
  $value=$null
  if ($p) {
    $phase='owner'; $owner=$null
    ${inspectOwner ? "$owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid; if ($owner.ReturnValue -ne 0) { @{ok=$false;phase=$phase;category='method-failed';code=[int]$owner.ReturnValue} | ConvertTo-Json -Compress; exit 0 }" : ""}
    $phase='serialize'
    $value=@{pid=$p.ProcessId;parent=$p.ParentProcessId;session=$p.SessionId;started=$p.CreationDate.ToUniversalTime().Ticks.ToString();path=$p.ExecutablePath;sid=$owner.Sid}
  }
  @{ok=$true;value=$value} | ConvertTo-Json -Compress
} catch {
  @{ok=$false;phase=$phase;category=$_.CategoryInfo.Category.ToString();code=[int]$_.Exception.HResult} | ConvertTo-Json -Compress
}`;
  let json;
  try {
    json = execute(["-NoProfile", "-NonInteractive", "-Command", command]);
  } catch (error) {
    const category =
      error?.code === "ETIMEDOUT"
        ? "timeout"
        : ["ENOENT", "EACCES", "EPERM"].includes(error?.code)
          ? error.code
          : Number.isInteger(error?.status)
            ? "exit-failed"
            : "spawn-failed";
    const code = Number.isInteger(error?.status) ? error.status : 0;
    throw new WindowsProcessQueryError("launch", category, code);
  }
  let result;
  try {
    result = JSON.parse(json);
  } catch {
    throw new WindowsProcessQueryError("response", "invalid-json");
  }
  if (result?.ok === false) {
    const phase = phases.has(result.phase) ? result.phase : "response";
    const category =
      categories.has(result.category) || (phase === "owner" && result.category === "method-failed")
        ? result.category
        : "operation-failed";
    const code =
      Number.isInteger(result.code) && Math.abs(result.code) <= 2 ** 31 ? result.code : 0;
    throw new WindowsProcessQueryError(phase, category, code);
  }
  if (result?.ok !== true || !("value" in result)) {
    throw new WindowsProcessQueryError("response", "invalid-envelope");
  }
  if (result.value === null) return undefined;
  const value = result.value;
  if (
    value?.pid !== pid ||
    !Number.isSafeInteger(value.parent) ||
    value.parent < 0 ||
    !Number.isSafeInteger(value.session) ||
    value.session < 0 ||
    typeof value.started !== "string" ||
    !/^\d+$/.test(value.started) ||
    (inspectOwner &&
      (typeof value.sid !== "string" || !/^S-1-5-21-(?:\d+-){3}\d+$/.test(value.sid)))
  ) {
    throw new WindowsProcessQueryError("response", "invalid-identity");
  }
  return value;
}
