const dedupeStrings = (values) => [...new Set(values)];
const ALL_DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
const MAX_FINITE_LANGUAGE_SIZE = 2048;
const MAX_CHAR_RANGE_SIZE = 256;
const MAX_QUANT_REPEAT = 32;
const SIMPLE_ESCAPES = { f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const OPAQUE_CLASSES = new Set(["B", "D", "w", "W", "s", "S"]);

const decodeEscapeChar = (pattern, pos, inClass) => {
  const esc = pattern[pos + 1];
  if (inClass && esc === "b") return { kind: "char", ch: "\b", next: pos + 2 };
  if (esc in SIMPLE_ESCAPES) return { kind: "char", ch: SIMPLE_ESCAPES[esc], next: pos + 2 };
  if (esc === "0" && !/^\d/.test(pattern[pos + 2] ?? "")) {
    return { kind: "char", ch: "\0", next: pos + 2 };
  }
  if (esc === "c" && /^[A-Za-z]/.test(pattern[pos + 2] ?? "")) {
    return {
      kind: "char",
      ch: String.fromCharCode(pattern.charCodeAt(pos + 2) % 32),
      next: pos + 3,
    };
  }
  if (esc === "x" && /^[0-9a-fA-F]{2}/.test(pattern.slice(pos + 2))) {
    return {
      kind: "char",
      ch: String.fromCharCode(Number.parseInt(pattern.slice(pos + 2, pos + 4), 16)),
      next: pos + 4,
    };
  }
  if (esc === "u") {
    const braced = /^\{([0-9a-fA-F]+)\}/.exec(pattern.slice(pos + 2));
    if (braced) {
      const cp = Number.parseInt(braced[1], 16);
      return cp <= 0x10ffff
        ? { kind: "char", ch: String.fromCodePoint(cp), next: pos + 2 + braced[0].length }
        : { kind: "unsupported", next: pos + 2 };
    }
    if (/^[0-9a-fA-F]{4}/.test(pattern.slice(pos + 2))) {
      return {
        kind: "char",
        ch: String.fromCharCode(Number.parseInt(pattern.slice(pos + 2, pos + 6), 16)),
        next: pos + 6,
      };
    }
    return { kind: "unsupported", next: pos + 2 };
  }
  if (esc === "x" || esc === "c" || (esc >= "0" && esc <= "9")) {
    return { kind: "unsupported", next: pos + 2 };
  }
  return { kind: "char", ch: esc, next: pos + 2 };
};

const readClassAtom = (pattern, pos) => {
  if (pattern[pos] !== "\\" || pos + 1 >= pattern.length) {
    return { kind: "char", ch: pattern[pos], next: pos + 1 };
  }
  const esc = pattern[pos + 1];
  if (esc === "d") return { kind: "set", values: ALL_DIGITS, next: pos + 2 };
  if (esc !== "B" && OPAQUE_CLASSES.has(esc)) return { kind: "opaque", next: pos + 2 };
  if (esc === "p" || esc === "P") {
    const braced = /^\{[^}]+\}/.exec(pattern.slice(pos + 2));
    return braced
      ? { kind: "opaque", next: pos + 2 + braced[0].length }
      : { kind: "unsupported", next: pos + 2 };
  }
  return decodeEscapeChar(pattern, pos, true);
};

const parseCharClass = (pattern, start, flags) => {
  if (flags.includes("v")) return { node: { kind: "unsupported" }, next: pattern.length };
  let i = start + 1;
  const negated = pattern[i] === "^";
  if (negated) i += 1;
  if (i >= pattern.length || pattern[i] === "]") {
    return { node: { kind: "unsupported" }, next: pattern.length };
  }
  const chars = [];
  let opaque = negated;
  while (i < pattern.length) {
    if (pattern[i] === "]") {
      const node = opaque
        ? { kind: "opaque", raw: pattern.slice(start, i + 1) }
        : { kind: "chars", values: dedupeStrings(chars) };
      return { node, next: i + 1 };
    }
    const left = readClassAtom(pattern, i);
    if (left.kind === "unsupported") return { node: { kind: "unsupported" }, next: pattern.length };
    if (left.kind === "opaque") {
      opaque = true;
      i = left.next;
      continue;
    }
    if (
      left.kind === "char" &&
      pattern[left.next] === "-" &&
      left.next + 1 < pattern.length &&
      pattern[left.next + 1] !== "]"
    ) {
      const right = readClassAtom(pattern, left.next + 1);
      if (right.kind === "unsupported")
        return { node: { kind: "unsupported" }, next: pattern.length };
      if (right.kind !== "char") {
        opaque = true;
        i = right.next;
        continue;
      }
      const lo = left.ch.codePointAt(0);
      const hi = right.ch.codePointAt(0);
      if (lo > hi) return { node: { kind: "unsupported" }, next: pattern.length };
      if (hi - lo + 1 > MAX_CHAR_RANGE_SIZE) opaque = true;
      else for (let cp = lo; cp <= hi; cp += 1) chars.push(String.fromCodePoint(cp));
      i = right.next;
      continue;
    }
    if (left.kind === "set") chars.push(...left.values);
    else chars.push(left.ch);
    i = left.next;
  }
  return { node: { kind: "unsupported" }, next: pattern.length };
};

const parseEscapeAtom = (pattern, pos) => {
  if (pos + 1 >= pattern.length) return { node: { kind: "unsupported" }, next: pattern.length };
  const esc = pattern[pos + 1];
  if (esc === "b") return { node: { kind: "anchor", raw: "\\b" }, next: pos + 2 };
  if (OPAQUE_CLASSES.has(esc)) return { node: { kind: "opaque", raw: `\\${esc}` }, next: pos + 2 };
  if (esc === "d") return { node: { kind: "chars", values: ALL_DIGITS }, next: pos + 2 };
  if (esc === "p" || esc === "P") {
    const braced = /^\{[^}]+\}/.exec(pattern.slice(pos + 2));
    return braced
      ? {
          node: { kind: "opaque", raw: pattern.slice(pos, pos + 2 + braced[0].length) },
          next: pos + 2 + braced[0].length,
        }
      : { node: { kind: "unsupported" }, next: pattern.length };
  }
  if ((esc >= "1" && esc <= "9") || esc === "k")
    return { node: { kind: "backref" }, next: pos + 2 };
  const decoded = decodeEscapeChar(pattern, pos, false);
  return decoded.kind === "char"
    ? { node: { kind: "chars", values: [decoded.ch] }, next: decoded.next }
    : { node: { kind: "unsupported" }, next: pattern.length };
};

const parseRegexGroup = (pattern, pos, flags) => {
  let bodyStart = pos + 1;
  let isLookaround = false;
  if (pattern.startsWith("(?:", pos)) bodyStart = pos + 3;
  else if (pattern.startsWith("(?<=", pos) || pattern.startsWith("(?<!", pos)) {
    bodyStart = pos + 4;
    isLookaround = true;
  } else if (pattern.startsWith("(?=", pos) || pattern.startsWith("(?!", pos)) {
    bodyStart = pos + 3;
    isLookaround = true;
  } else if (pattern.startsWith("(?<", pos)) {
    const gt = pattern.indexOf(">", pos + 3);
    if (gt === -1) return { node: { kind: "unsupported" }, next: pattern.length };
    bodyStart = gt + 1;
  } else if (pattern.startsWith("(?", pos)) {
    return { node: { kind: "unsupported" }, next: pattern.length };
  }
  const inner = parseRegexAlt(pattern, bodyStart, flags);
  if (pattern[inner.next] !== ")") return { node: { kind: "unsupported" }, next: pattern.length };
  if (isLookaround) {
    if (hasNodeKind(inner.node, "unsupported") || hasNodeKind(inner.node, "backref")) {
      return { node: inner.node, next: inner.next + 1 };
    }
    return {
      node: { kind: "opaque", raw: pattern.slice(pos, inner.next + 1) },
      next: inner.next + 1,
    };
  }
  return { node: inner.node, next: inner.next + 1 };
};

const parseRegexAtom = (pattern, pos, flags) => {
  const ch = pattern[pos];
  if (ch === "(") return parseRegexGroup(pattern, pos, flags);
  if (ch === "[") return parseCharClass(pattern, pos, flags);
  if (ch === "\\") return parseEscapeAtom(pattern, pos);
  if (ch === "^" || ch === "$") return { node: { kind: "anchor", raw: ch }, next: pos + 1 };
  if (ch === ".") return { node: { kind: "opaque", raw: "." }, next: pos + 1 };
  if (ch === "?" || ch === "*" || ch === "+" || ch === "{" || ch === "}") {
    return { node: { kind: "unsupported" }, next: pattern.length };
  }
  return { node: { kind: "chars", values: [ch] }, next: pos + 1 };
};

const makeSeq = (items) => {
  const flat = [];
  for (const item of items) {
    if (item.kind === "empty") continue;
    if (item.kind === "seq") flat.push(...item.items);
    else flat.push(item);
  }
  return flat.length === 0
    ? { kind: "empty" }
    : flat.length === 1
      ? flat[0]
      : { kind: "seq", items: flat };
};

const readQuantifier = (pattern, pos) => {
  const ch = pattern[pos];
  if (ch === "?") return { min: 0, max: 1, next: pos + 1 };
  if (ch === "*") return { min: 0, max: Infinity, next: pos + 1 };
  if (ch === "+") return { min: 1, max: Infinity, next: pos + 1 };
  if (ch !== "{") return null;
  const brace = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
  if (!brace) return { invalid: true, next: pattern.length };
  const min = Number(brace[1]);
  const max = brace[2] === undefined ? min : brace[2] === "" ? Infinity : Number(brace[2]);
  return min > max
    ? { invalid: true, next: pattern.length }
    : { min, max, next: pos + brace[0].length };
};

const parseRegexSeq = (pattern, start, flags) => {
  const items = [];
  let pos = start;
  while (pos < pattern.length && pattern[pos] !== "|" && pattern[pos] !== ")") {
    const atom = parseRegexAtom(pattern, pos, flags);
    let node = atom.node;
    pos = atom.next;
    if (node.kind === "unsupported" || node.kind === "backref") return { node, next: pos };
    const quant = readQuantifier(pattern, pos);
    if (quant !== null) {
      if (quant.invalid || node.kind === "anchor" || node.kind === "empty") {
        return { node: { kind: "unsupported" }, next: pattern.length };
      }
      pos = quant.next;
      if (pattern[pos] === "?") pos += 1;
      if (
        pattern[pos] === "?" ||
        pattern[pos] === "*" ||
        pattern[pos] === "+" ||
        pattern[pos] === "{"
      ) {
        return { node: { kind: "unsupported" }, next: pattern.length };
      }
      node = { kind: "quant", node, min: quant.min, max: quant.max };
    }
    items.push(node);
  }
  return { node: makeSeq(items), raw: pattern.slice(start, pos), next: pos };
};

const parseRegexAlt = (pattern, start, flags) => {
  const branches = [];
  let pos = start;
  while (true) {
    const seq = parseRegexSeq(pattern, pos, flags);
    if (seq.node.kind === "unsupported" || seq.node.kind === "backref") {
      return { node: seq.node, next: seq.next };
    }
    if (seq.node.kind === "alt") branches.push(...seq.node.branches);
    else branches.push({ ...seq.node, raw: seq.raw });
    pos = seq.next;
    if (pattern[pos] !== "|") break;
    pos += 1;
  }
  return { node: branches.length === 1 ? branches[0] : { kind: "alt", branches }, next: pos };
};

const hasNodeKind = (node, kind) => {
  if (node.kind === kind) return true;
  if (node.kind === "seq") return node.items.some((item) => hasNodeKind(item, kind));
  if (node.kind === "alt") return node.branches.some((branch) => hasNodeKind(branch, kind));
  if (node.kind === "quant") return hasNodeKind(node.node, kind);
  return false;
};

const canonicalKey = (node) => {
  if (node.kind === "empty") return "empty";
  if (node.kind === "anchor" || node.kind === "opaque") return `${node.kind}:${node.raw}`;
  if (node.kind === "chars") return `chars:${JSON.stringify([...node.values].sort())}`;
  if (node.kind === "seq") return `seq(${node.items.map(canonicalKey).join(",")})`;
  if (node.kind === "alt") return `alt(${node.branches.map(canonicalKey).join("|")})`;
  if (node.kind === "quant") return `quant(${node.min},${node.max},${canonicalKey(node.node)})`;
  return node.kind;
};

const finiteChars = (node) => {
  if (node.kind === "chars") return new Set(node.values);
  if (node.kind === "alt") {
    const union = new Set();
    for (const branch of node.branches) {
      const chars = finiteChars(branch);
      if (chars === null) return null;
      for (const ch of chars) union.add(ch);
    }
    return union;
  }
  return null;
};

const isOptionalAnchorFree = (node) =>
  node.kind === "empty" ||
  (node.kind === "quant" &&
    node.min === 0 &&
    !hasNodeKind(node.node, "anchor") &&
    !hasNodeKind(node.node, "opaque"));

const nodePreserves = (beforeNode, afterNode) => {
  if (canonicalKey(beforeNode) === canonicalKey(afterNode)) return true;
  if (beforeNode.kind === "alt")
    return beforeNode.branches.every((branch) => nodePreserves(branch, afterNode));
  if (
    afterNode.kind === "alt" &&
    afterNode.branches.some((branch) => nodePreserves(beforeNode, branch))
  ) {
    return true;
  }
  const bChars = finiteChars(beforeNode);
  const aChars = finiteChars(afterNode);
  if (bChars !== null && aChars !== null && [...bChars].every((ch) => aChars.has(ch))) return true;
  if (
    beforeNode.kind === "quant" &&
    afterNode.kind === "quant" &&
    afterNode.min <= beforeNode.min &&
    afterNode.max >= beforeNode.max &&
    nodePreserves(beforeNode.node, afterNode.node)
  ) {
    return true;
  }
  if (
    afterNode.kind === "quant" &&
    afterNode.min <= 1 &&
    afterNode.max >= 1 &&
    nodePreserves(beforeNode, afterNode.node)
  ) {
    return true;
  }
  const bItems = beforeNode.kind === "seq" ? beforeNode.items : [beforeNode];
  const aItems = afterNode.kind === "seq" ? afterNode.items : [afterNode];
  let prefix = 0;
  while (
    prefix < bItems.length &&
    prefix < aItems.length &&
    canonicalKey(bItems[prefix]) === canonicalKey(aItems[prefix])
  ) {
    prefix += 1;
  }
  let bEnd = bItems.length - 1;
  let aEnd = aItems.length - 1;
  while (
    bEnd >= prefix &&
    aEnd >= prefix &&
    canonicalKey(bItems[bEnd]) === canonicalKey(aItems[aEnd])
  ) {
    bEnd -= 1;
    aEnd -= 1;
  }
  if (prefix > 0 || bEnd < bItems.length - 1) {
    const bRest = bItems.slice(prefix, bEnd + 1);
    const aRest = aItems.slice(prefix, aEnd + 1);
    if (bRest.length === 0) return aRest.every(isOptionalAnchorFree);
    if (aRest.length > 0) return nodePreserves(makeSeq(bRest), makeSeq(aRest));
  }
  return false;
};

const combineFiniteLists = (lists) => {
  let acc = [""];
  for (const list of lists) {
    if (list.length === 0) return [];
    if (list.length === 1 && list[0] === "") continue;
    if (acc.length * list.length > MAX_FINITE_LANGUAGE_SIZE) return null;
    const next = [];
    for (const prefix of acc) {
      for (const suffix of list) next.push(`${prefix}${suffix}`);
    }
    acc = dedupeStrings(next);
    if (acc.length > MAX_FINITE_LANGUAGE_SIZE) return null;
  }
  return acc;
};

const enumerateFiniteLanguage = (node) => {
  if (node.kind === "empty" || node.kind === "anchor") return [""];
  if (node.kind === "chars")
    return node.values.length <= MAX_FINITE_LANGUAGE_SIZE ? dedupeStrings(node.values) : null;
  if (node.kind === "alt") {
    const out = [];
    for (const branch of node.branches) {
      const words = enumerateFiniteLanguage(branch);
      if (words === null) return null;
      out.push(...words);
      if (out.length > MAX_FINITE_LANGUAGE_SIZE * 2) return null;
    }
    const unique = dedupeStrings(out);
    return unique.length <= MAX_FINITE_LANGUAGE_SIZE ? unique : null;
  }
  if (node.kind === "seq") {
    const lists = [];
    for (const item of node.items) {
      const words = enumerateFiniteLanguage(item);
      if (words === null) return null;
      lists.push(words);
    }
    return combineFiniteLists(lists);
  }
  if (node.kind === "quant") {
    if (!Number.isFinite(node.max) || node.max > MAX_QUANT_REPEAT) return null;
    const inner = enumerateFiniteLanguage(node.node);
    if (inner === null || inner.length === 0) return null;
    const out = [];
    for (let count = node.min; count <= node.max; count += 1) {
      const repeated =
        count === 0 ? [""] : combineFiniteLists(Array.from({ length: count }, () => inner));
      if (repeated === null) return null;
      out.push(...repeated);
      if (out.length > MAX_FINITE_LANGUAGE_SIZE * 2) return null;
    }
    const unique = dedupeStrings(out);
    return unique.length <= MAX_FINITE_LANGUAGE_SIZE ? unique : null;
  }
  return null;
};

const toggleAsciiCase = (text) =>
  [...text].map((ch, idx) => (idx % 2 === 0 ? ch.toLowerCase() : ch.toUpperCase())).join("");

const finiteLanguageMatchesAfter = (words, beforeRe, beforeFlags, afterRe, afterFlags) => {
  if (words === null || words.length === 0) return false;
  const ignoreCase = beforeFlags.includes("i");
  const multiline = beforeFlags.includes("m") || afterFlags.includes("m");
  let matchedAny = false;
  for (const word of words) {
    const variants = ignoreCase
      ? dedupeStrings([word, word.toLowerCase(), word.toUpperCase(), toggleAsciiCase(word)])
      : [word];
    for (const v of variants) {
      const probes = [
        v,
        ` ${v}`,
        `${v} `,
        ` ${v} `,
        `a${v}`,
        `${v}a`,
        `a${v}a`,
        `!${v}`,
        `${v}!`,
        `!${v}!`,
      ];
      if (multiline) probes.push(`\n${v}`, `${v}\n`, `\n${v}\n`);
      for (const probe of probes) {
        if (!beforeRe.test(probe)) continue;
        matchedAny = true;
        if (!afterRe.test(probe)) return false;
      }
    }
  }
  return matchedAny;
};

export const regexPreservesPattern = (beforePattern, beforeFlags, afterPattern, afterFlags) => {
  if (typeof beforePattern !== "string" || typeof afterPattern !== "string") return false;
  if ([...beforeFlags].some((ch) => !afterFlags.includes(ch))) return false;
  if (afterFlags.includes("y") && !beforeFlags.includes("y")) return false;
  const beforeTestFlags = beforeFlags.replace(/[gy]/g, "");
  const afterTestFlags = afterFlags.replace(/[gy]/g, "");
  let beforeRe;
  let afterRe;
  try {
    beforeRe = RegExp(beforePattern, beforeTestFlags);
    afterRe = RegExp(afterPattern, afterTestFlags);
  } catch {
    return false;
  }
  if (beforePattern === afterPattern) return true;
  const parsedBefore = parseRegexAlt(beforePattern, 0, beforeTestFlags);
  const parsedAfter = parseRegexAlt(afterPattern, 0, afterTestFlags);
  if (
    parsedBefore.next !== beforePattern.length ||
    hasNodeKind(parsedBefore.node, "unsupported") ||
    hasNodeKind(parsedBefore.node, "backref")
  ) {
    return false;
  }
  const afterClean =
    parsedAfter.next === afterPattern.length &&
    !hasNodeKind(parsedAfter.node, "unsupported") &&
    !hasNodeKind(parsedAfter.node, "backref");
  if (afterClean && nodePreserves(parsedBefore.node, parsedAfter.node)) return true;
  const fullWords = enumerateFiniteLanguage(parsedBefore.node);
  if (fullWords !== null)
    return finiteLanguageMatchesAfter(fullWords, beforeRe, beforeFlags, afterRe, afterFlags);
  if (parsedBefore.node.kind === "alt") {
    return parsedBefore.node.branches.every((branch) => {
      if (afterClean && nodePreserves(branch, parsedAfter.node)) return true;
      const branchWords = enumerateFiniteLanguage(branch);
      if (branchWords === null || branch.raw === undefined) return false;
      try {
        return finiteLanguageMatchesAfter(
          branchWords,
          RegExp(branch.raw, beforeTestFlags),
          beforeFlags,
          afterRe,
          afterFlags,
        );
      } catch {
        return false;
      }
    });
  }
  return false;
};
