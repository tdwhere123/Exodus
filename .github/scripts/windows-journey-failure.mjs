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
