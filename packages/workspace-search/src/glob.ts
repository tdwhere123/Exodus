/**
 * Minimal glob matcher for file basenames / relative paths.
 * Supports *, ?, ** across path segments. Not a full bash globber.
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

/** Convert a simple glob to a RegExp matched against a posix-ish relative path. */
export function globToRegExp(glob: string, ignoreCase = false): RegExp {
  const normalized = glob.replace(/\\/g, "/");
  let pattern = "";
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === "*" && normalized[i + 1] === "*") {
      // ** optionally followed by /
      if (normalized[i + 2] === "/") {
        pattern += "(?:.*/)?";
        i += 3;
      } else {
        pattern += ".*";
        i += 2;
      }
      continue;
    }
    if (ch === "*") {
      pattern += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      pattern += "[^/]";
      i += 1;
      continue;
    }
    pattern += escapeRegExp(ch);
    i += 1;
  }
  return new RegExp(`^${pattern}$`, ignoreCase ? "i" : "");
}

export function matchGlob(relativePath: string, glob: string, ignoreCase = false): boolean {
  const path = relativePath.replace(/\\/g, "/");
  return globToRegExp(glob, ignoreCase).test(path);
}
