const globCache = new Map();

const parseGlobBracketClass = (pattern, start) => {
  let i = start + 1;
  const negated = i < pattern.length && (pattern[i] === "!" || pattern[i] === "^");
  if (negated) i += 1;
  const items = [];
  const esc = (c) => ("\\]-^".includes(c) ? `\\${c}` : c);
  const readAtom = (idx) => {
    const c = pattern[idx];
    if (c === "[" || c === "/") return null;
    if (c !== "\\") return { ch: c, next: idx + 1 };
    if (idx + 1 >= pattern.length || pattern[idx + 1] === "/") return null;
    return { ch: pattern[idx + 1], next: idx + 2 };
  };
  while (i < pattern.length) {
    if (pattern[i] === "]") {
      if (items.length === 0) return null;
      const body = items.join("");
      return { end: i, regex: negated ? `[^/${body}]` : `(?!/)[${body}]` };
    }
    const left = readAtom(i);
    if (!left) return null;
    if (
      left.next + 1 < pattern.length &&
      pattern[left.next] === "-" &&
      pattern[left.next + 1] !== "]"
    ) {
      const right = readAtom(left.next + 1);
      if (!right || left.ch.charCodeAt(0) > right.ch.charCodeAt(0)) return null;
      items.push(`${esc(left.ch)}-${esc(right.ch)}`);
      i = right.next;
    } else {
      items.push(esc(left.ch));
      i = left.next;
    }
  }
  return null;
};

const stepGlobNonBrace = (str, i) => {
  if (str[i] === "\\") return i + 1;
  if (str[i] === "[") return parseGlobBracketClass(str, i)?.end ?? i;
  return i;
};

export const expandBraces = (pattern) => {
  let start = -1;
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === "{") {
      start = i;
      break;
    }
    i = stepGlobNonBrace(pattern, i);
  }
  if (start === -1) return [pattern];
  let end = -1;
  for (let i = start, depth = 0; i < pattern.length; i += 1) {
    if (pattern[i] === "{") depth += 1;
    else if (pattern[i] === "}" && --depth === 0) {
      end = i;
      break;
    } else i = stepGlobNonBrace(pattern, i);
  }
  if (end === -1) return [pattern];
  const body = pattern.slice(start + 1, end);
  const parts = [];
  let partStart = 0;
  for (let i = 0, inner = 0; i < body.length; i += 1) {
    if (body[i] === "{") inner += 1;
    else if (body[i] === "}") inner -= 1;
    else if (body[i] === "," && inner === 0) {
      parts.push(body.slice(partStart, i));
      partStart = i + 1;
    } else i = stepGlobNonBrace(body, i);
  }
  parts.push(body.slice(partStart));
  return parts.flatMap((part) =>
    expandBraces(`${pattern.slice(0, start)}${part}${pattern.slice(end + 1)}`),
  );
};

const singleGlobToRegex = (glob) => {
  let regex = "^";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "\\" && i + 1 < glob.length) {
      const next = glob[(i += 1)];
      regex += ".+^$()|[]\\*?{}".includes(next) ? `\\${next}` : next;
    } else if (ch === "*" && glob[i + 1] === "*" && glob[i + 2] === "/") {
      regex += "(?:.*/)?";
      i += 2;
    } else if (ch === "*" && glob[i + 1] === "*") {
      regex += ".*";
      i += 1;
    } else if (ch === "*") regex += "[^/]*";
    else if (ch === "?") regex += "[^/]";
    else if (ch === "[") {
      const cls = parseGlobBracketClass(glob, i);
      if (cls) {
        regex += cls.regex;
        i = cls.end;
      } else regex += "\\[";
    } else regex += ".+^$()|[]\\".includes(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(`${regex}$`);
};

export const compileGlob = (pattern) => {
  let matcher = globCache.get(pattern);
  if (!matcher) {
    const regexes = expandBraces(pattern).map(singleGlobToRegex);
    matcher = (value) => regexes.some((re) => re.test(value));
    globCache.set(pattern, matcher);
  }
  return matcher;
};

export const matchesAnyGlob = (value, patterns) =>
  Array.isArray(patterns) && patterns.some((pattern) => compileGlob(pattern)(value));

export const matchesRootSet = (filePath, roots) =>
  !roots?.length ||
  roots.some((r) => {
    const clean = r.replace(/\/+$/, "");
    return (
      filePath === clean ||
      filePath.startsWith(`${clean}/`) ||
      compileGlob(clean)(filePath) ||
      compileGlob(`${clean}/**`)(filePath)
    );
  });

export const isValidOwnerScope = (s) => {
  if (typeof s !== "string" || !s.replace(/\/+$/, "") || s.startsWith("/") || s.includes("//"))
    return false;
  if (/(?:^|[/{,])\.\.(?:$|[/},])/.test(s) || /[\x00-\x1f\x7f]/.test(s)) return false;
  if (/(?:^|[^\\])(?:\\\\)*[\s()]/.test(s) || /(?:^|[^\\])(?:\\\\)*\\$/.test(s)) return false;
  const braces = [];
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "\\") {
      i += 1;
      if (braces.length > 0) braces[braces.length - 1] += 1;
    } else if (ch === "[") {
      const cls = parseGlobBracketClass(s, i);
      if (!cls) return false;
      i = cls.end;
      if (braces.length > 0) braces[braces.length - 1] += 1;
    } else if (ch === "]") return false;
    else if (ch === "{") braces.push(0);
    else if (ch === ",") {
      if (braces.length > 0) {
        if (braces[braces.length - 1] === 0) return false;
        braces[braces.length - 1] = 0;
      }
    } else if (ch === "}") {
      const len = braces.pop();
      if (!len) return false;
      if (braces.length > 0) braces[braces.length - 1] += 1;
    } else if (braces.length > 0) braces[braces.length - 1] += 1;
  }
  return braces.length === 0;
};
