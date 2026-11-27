import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { matchesAnyGlob } from "./structureGlobs.mjs";
import { createCollector } from "./structureRules.mjs";

const lineNumberFromOffset = (text, index) => {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
};

const markdownSectionLines = (lines, headings, options = {}) => {
  const ignored = new Set();
  if (!headings?.length) return ignored;
  const hasPatterns = options.patterns !== undefined;
  const patternRegexes = (options.patterns ?? []).map((p) => new RegExp(p));
  let sectionLevel = 0;
  let fence = "";
  for (const [index, line] of lines.entries()) {
    let isFenceMarker = false;
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) {
        fence = marker[1];
        isFenceMarker = true;
      } else if (marker[1].startsWith(fence) && marker[2].trim() === "") {
        fence = "";
        isFenceMarker = true;
      }
    } else if (!fence) {
      const heading = /^ {0,3}(#{1,6})\s+/.exec(line);
      if (heading) {
        const level = heading[1].length;
        if (level <= sectionLevel) sectionLevel = 0;
        const trimmed = line.trim();
        if (headings.some((heading) => trimmed === heading || trimmed.startsWith(`${heading} `))) {
          sectionLevel = level;
        }
      }
    }
    if (sectionLevel) {
      if (!hasPatterns) {
        ignored.add(index + 1);
      } else if (!fence && !isFenceMarker && patternRegexes.some((re) => re.test(line))) {
        ignored.add(index + 1);
      }
    }
  }
  return ignored;
};

const matchingLineNumbers = (lines, patterns) => {
  const ignored = new Set();
  if (!patterns?.length) return ignored;
  const regexes = patterns.map((p) => new RegExp(p));
  for (const [index, line] of lines.entries()) {
    if (regexes.some((re) => re.test(line))) ignored.add(index + 1);
  }
  return ignored;
};

const readNamingText = (absolutePath) => {
  try {
    const realPath = NodeFS.realpathSync.native(absolutePath);
    // An indexed path can have been replaced by a link in the working tree.
    if (NodePath.relative(absolutePath, realPath) || !NodeFS.statSync(realPath).isFile()) return;
    const bytes = NodeFS.readFileSync(realPath);
    if (!bytes.includes(0)) return bytes.toString("utf8");
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) throw error;
  }
};

const SOURCE_CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

export const evaluateForbiddenIds = (graph, policy, files = graph.allFiles) => {
  const rule = policy.forbiddenIds;
  if (!rule) return [];
  const findings = [];
  const add = createCollector(findings, "forbidden-ids");
  const root = NodeFS.realpathSync.native(graph.rootDir);
  const binaryExtensions = new Set(rule.binaryExtensions ?? []);
  const codeIdExtensions = new Set(rule.codeIdExtensions ?? []);
  const compiled = (rule.rules ?? []).map((entry) => ({
    id: entry.id,
    description: entry.description ?? entry.id,
    regex: new RegExp(entry.pattern, entry.flags ?? "g"),
    codeOnly: entry.codeOnly ?? false,
    paths: entry.paths ?? [],
    excludePaths: entry.excludePaths ?? [],
    ignoreLineRegexes: (entry.ignoreLinePatterns ?? []).map((p) => new RegExp(p)),
  }));
  for (const relPath of new Set(files)) {
    const ext = NodePath.posix.extname(relPath);
    if (binaryExtensions.has(ext.toLowerCase()) || matchesAnyGlob(relPath, rule.excludePaths))
      continue;
    const source = readNamingText(NodePath.join(root, relPath));
    if (source === undefined) continue;
    const namingOnly =
      relPath.startsWith("docs/") ||
      relPath.startsWith(".do-it/") ||
      relPath.endsWith("/legacy-ade/INVENTORY.md") ||
      (!relPath.includes("/") && (ext === ".md" || relPath === "pnpm-lock.yaml")) ||
      !(
        graph.files.has(relPath) ||
        SOURCE_CODE_EXTENSIONS.has(ext) ||
        codeIdExtensions.has(ext) ||
        (ext === "" && relPath.startsWith(".vite-hooks/"))
      );
    const applicable = compiled.filter(
      (item) =>
        !(namingOnly && item.codeOnly) &&
        (item.paths.length === 0 || matchesAnyGlob(relPath, item.paths)) &&
        !matchesAnyGlob(relPath, item.excludePaths),
    );
    for (const item of applicable) {
      item.regex.lastIndex = 0;
      const pathMatch = item.regex.exec(relPath);
      if (pathMatch) {
        add(
          "error",
          relPath,
          `Forbidden identifier "${pathMatch[0]}" in path (${item.description})`,
          {
            ruleId: item.id,
            details: { token: pathMatch[0], inPath: true },
          },
        );
      }
    }
    const lines = source.split(/\r?\n/);
    const masks = (rule.maskFileLinePatterns?.[relPath] ?? []).map(
      (pattern) => new RegExp(pattern, "g"),
    );
    const text =
      masks.length === 0
        ? source
        : lines
            .map((line) =>
              masks.reduce(
                (masked, pattern) => masked.replace(pattern, (match) => " ".repeat(match.length)),
                line,
              ),
            )
            .join("\n");
    const sectionRule = rule.ignoreMarkdownSectionLinePatterns?.[relPath];
    const ignoredLines = new Set([
      ...markdownSectionLines(lines, rule.ignoreMarkdownSections?.[relPath]),
      ...markdownSectionLines(lines, sectionRule?.headings, {
        patterns: sectionRule?.patterns ?? [],
      }),
      ...matchingLineNumbers(lines, rule.ignoreFileLinePatterns?.[relPath]),
    ]);
    for (const item of applicable) {
      item.regex.lastIndex = 0;
      let match;
      while ((match = item.regex.exec(text)) !== null) {
        if (match[0].length === 0) {
          item.regex.lastIndex += 1;
          continue;
        }
        const line = lineNumberFromOffset(text, match.index);
        const lineText = lines[line - 1] ?? "";
        if (ignoredLines.has(line) || item.ignoreLineRegexes.some((re) => re.test(lineText))) {
          if (!item.regex.global) break;
          continue;
        }
        add("error", relPath, `Forbidden identifier "${match[0]}" (${item.description})`, {
          ruleId: item.id,
          line,
          details: { token: match[0] },
        });
        if (!item.regex.global) break;
      }
    }
  }
  return findings;
};

const dedupeStrings = (values) => [...new Set(values)];

const readClassAtom = (pattern, pos) => {
  if (pattern[pos] !== "\\" || pos + 1 >= pattern.length) {
    return { kind: "char", ch: pattern[pos], next: pos + 1 };
  }
  const esc = pattern[pos + 1];
  if (esc === "d") return { kind: "set", values: ["0", "5", "9"], next: pos + 2 };
  if (esc === "D") return { kind: "set", values: ["a", "-"], next: pos + 2 };
  if (esc === "w") return { kind: "set", values: ["a", "Z", "0", "_"], next: pos + 2 };
  if (esc === "W") return { kind: "set", values: [" ", "-"], next: pos + 2 };
  if (esc === "s") return { kind: "set", values: [" ", "\t"], next: pos + 2 };
  if (esc === "S") return { kind: "set", values: ["a", "0"], next: pos + 2 };
  if (esc === "n") return { kind: "char", ch: "\n", next: pos + 2 };
  if (esc === "r") return { kind: "char", ch: "\r", next: pos + 2 };
  if (esc === "t") return { kind: "char", ch: "\t", next: pos + 2 };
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
      return {
        kind: "char",
        ch: String.fromCodePoint(Number.parseInt(braced[1], 16)),
        next: pos + 2 + braced[0].length,
      };
    }
    if (/^[0-9a-fA-F]{4}/.test(pattern.slice(pos + 2))) {
      return {
        kind: "char",
        ch: String.fromCharCode(Number.parseInt(pattern.slice(pos + 2, pos + 6), 16)),
        next: pos + 6,
      };
    }
  }
  return { kind: "char", ch: esc, next: pos + 2 };
};

const parseCharClass = (pattern, start) => {
  let i = start + 1;
  const negated = pattern[i] === "^";
  if (negated) i += 1;
  const firstContent = i;
  const samples = [];
  while (i < pattern.length) {
    if (pattern[i] === "]" && i > firstContent) {
      if (negated) {
        const re = new RegExp(`^${pattern.slice(start, i + 1)}$`);
        const probes = ["a", "Z", "0", "_", "-", " ", "/", ".", "!", "@", '"', "'"];
        return {
          node: { kind: "literals", values: probes.filter((ch) => re.test(ch)) },
          next: i + 1,
        };
      }
      return { node: { kind: "literals", values: dedupeStrings(samples) }, next: i + 1 };
    }
    const left = readClassAtom(pattern, i);
    if (
      left.kind === "char" &&
      pattern[left.next] === "-" &&
      left.next + 1 < pattern.length &&
      pattern[left.next + 1] !== "]"
    ) {
      const right = readClassAtom(pattern, left.next + 1);
      if (right.kind === "char" && left.ch.codePointAt(0) <= right.ch.codePointAt(0)) {
        const lo = left.ch.codePointAt(0);
        const hi = right.ch.codePointAt(0);
        if (hi - lo <= 10) {
          for (let cp = lo; cp <= hi; cp += 1) samples.push(String.fromCodePoint(cp));
        } else {
          samples.push(
            String.fromCodePoint(lo),
            String.fromCodePoint(Math.floor((lo + hi) / 2)),
            String.fromCodePoint(hi),
          );
        }
        i = right.next;
        continue;
      }
    }
    if (left.kind === "set") samples.push(...left.values);
    else samples.push(left.ch);
    i = left.next;
  }
  return { node: { kind: "unsupported" }, next: pattern.length };
};

const parseEscapeAtom = (pattern, pos) => {
  if (pos + 1 >= pattern.length) return { node: { kind: "unsupported" }, next: pattern.length };
  const esc = pattern[pos + 1];
  if (esc === "b" || esc === "B") return { node: { kind: "zero" }, next: pos + 2 };
  if (esc === "d") return { node: { kind: "literals", values: ["0", "5", "9"] }, next: pos + 2 };
  if (esc === "D") return { node: { kind: "literals", values: ["a", "-"] }, next: pos + 2 };
  if (esc === "w") {
    return { node: { kind: "literals", values: ["a", "Z", "0", "_"] }, next: pos + 2 };
  }
  if (esc === "W") return { node: { kind: "literals", values: [" ", "-"] }, next: pos + 2 };
  if (esc === "s") return { node: { kind: "literals", values: [" ", "\t"] }, next: pos + 2 };
  if (esc === "S") return { node: { kind: "literals", values: ["a", "0"] }, next: pos + 2 };
  if (esc === "n") return { node: { kind: "literals", values: ["\n"] }, next: pos + 2 };
  if (esc === "r") return { node: { kind: "literals", values: ["\r"] }, next: pos + 2 };
  if (esc === "t") return { node: { kind: "literals", values: ["\t"] }, next: pos + 2 };
  if ((esc >= "1" && esc <= "9") || esc === "k") {
    return { node: { kind: "unsupported" }, next: pos + 2 };
  }
  const atom = readClassAtom(pattern, pos);
  return { node: { kind: "literals", values: [atom.ch] }, next: atom.next };
};

const parseRegexAlt = (pattern, start) => {
  const branches = [];
  let pos = start;
  while (true) {
    const seq = parseRegexSeq(pattern, pos);
    branches.push(seq.node);
    pos = seq.next;
    if (pattern[pos] !== "|") break;
    pos += 1;
  }
  return {
    node: branches.length === 1 ? branches[0] : { kind: "alt", branches },
    next: pos,
  };
};

const parseRegexAtom = (pattern, pos) => {
  const ch = pattern[pos];
  if (ch === "(") {
    let bodyStart = pos + 1;
    let isLookaround = false;
    if (pattern.startsWith("(?:", pos)) {
      bodyStart = pos + 3;
    } else if (pattern.startsWith("(?<=", pos) || pattern.startsWith("(?<!", pos)) {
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
    const inner = parseRegexAlt(pattern, bodyStart);
    if (pattern[inner.next] !== ")") {
      return { node: { kind: "unsupported" }, next: pattern.length };
    }
    return { node: isLookaround ? { kind: "zero" } : inner.node, next: inner.next + 1 };
  }
  if (ch === "[") return parseCharClass(pattern, pos);
  if (ch === "\\") return parseEscapeAtom(pattern, pos);
  if (ch === "^" || ch === "$") return { node: { kind: "zero" }, next: pos + 1 };
  if (ch === ".") return { node: { kind: "literals", values: ["a", "0", " "] }, next: pos + 1 };
  if (ch === "?" || ch === "*" || ch === "+") {
    return { node: { kind: "unsupported" }, next: pattern.length };
  }
  return { node: { kind: "literals", values: [ch] }, next: pos + 1 };
};

const parseRegexSeq = (pattern, start) => {
  const items = [];
  let pos = start;
  while (pos < pattern.length && pattern[pos] !== "|" && pattern[pos] !== ")") {
    const atom = parseRegexAtom(pattern, pos);
    let node = atom.node;
    pos = atom.next;
    let min = 1;
    let max = 1;
    let quantified = false;
    if (pattern[pos] === "?") {
      min = 0;
      max = 1;
      pos += 1;
      quantified = true;
    } else if (pattern[pos] === "*") {
      min = 0;
      max = Infinity;
      pos += 1;
      quantified = true;
    } else if (pattern[pos] === "+") {
      min = 1;
      max = Infinity;
      pos += 1;
      quantified = true;
    } else if (pattern[pos] === "{") {
      const brace = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
      if (brace) {
        min = Number(brace[1]);
        max = brace[2] === undefined ? min : brace[2] === "" ? Infinity : Number(brace[2]);
        pos += brace[0].length;
        quantified = true;
      }
    }
    if (quantified) {
      if (pattern[pos] === "?") pos += 1;
      node = { kind: "quant", node, min, max };
    }
    items.push(node);
  }
  return { node: items.length === 1 ? items[0] : { kind: "seq", items }, next: pos };
};

const combineSeqWitnesses = (lists) => {
  let acc = [""];
  for (const list of lists) {
    if (list.length === 0) return [];
    if (list.length === 1 && list[0] === "") continue;
    if (acc.length * list.length <= 128) {
      acc = dedupeStrings(acc.flatMap((prefix) => list.map((suffix) => `${prefix}${suffix}`)));
    } else {
      const next = [];
      for (let i = 0; i < acc.length; i += 1) next.push(`${acc[i]}${list[0]}`);
      for (let j = 1; j < list.length; j += 1) next.push(`${acc[j % acc.length]}${list[j]}`);
      acc = dedupeStrings(next);
    }
  }
  return acc;
};

const materializeWitnesses = (node) => {
  if (node.kind === "unsupported") return null;
  if (node.kind === "zero") return [""];
  if (node.kind === "literals") return node.values;
  if (node.kind === "alt") {
    const out = [];
    for (const branch of node.branches) {
      const w = materializeWitnesses(branch);
      if (w === null) return null;
      out.push(...w);
    }
    return dedupeStrings(out);
  }
  if (node.kind === "seq") {
    const lists = [];
    for (const item of node.items) {
      const w = materializeWitnesses(item);
      if (w === null) return null;
      lists.push(w);
    }
    return combineSeqWitnesses(lists);
  }
  if (node.kind === "quant") {
    const inner = materializeWitnesses(node.node);
    if (inner === null || inner.length === 0) return null;
    const out = [];
    if (node.min === 0) out.push("");
    if (node.min <= 1 && node.max >= 1) out.push(...inner);
    if (node.max >= 2) {
      const repMin = Math.max(node.min, 2);
      if (repMin <= 16) {
        out.push(inner[0].repeat(repMin));
        if (inner.length > 1) out.push(inner[inner.length - 1].repeat(repMin));
      }
      if (Number.isFinite(node.max) && node.max > node.min && node.max > 2 && node.max <= 16) {
        out.push(inner[0].repeat(node.max));
      }
    }
    return dedupeStrings(out);
  }
  return null;
};

export const regexPreservesPattern = (beforePattern, beforeFlags, afterPattern, afterFlags) => {
  const beforeRe = new RegExp(beforePattern, beforeFlags.replace(/[gy]/g, ""));
  const afterRe = new RegExp(afterPattern, afterFlags.replace(/[gy]/g, ""));
  const parsed = parseRegexAlt(beforePattern, 0);
  if (parsed.next !== beforePattern.length) return false;
  const witnesses = materializeWitnesses(parsed.node);
  if (witnesses === null || witnesses.length === 0) return false;
  const ignoreCase = beforeFlags.includes("i");
  const multiline = beforeFlags.includes("m");
  const probes = [];
  for (const witness of witnesses) {
    const variants = ignoreCase
      ? dedupeStrings([witness, witness.toLowerCase(), witness.toUpperCase()])
      : [witness];
    for (const variant of variants) {
      probes.push(variant, ` ${variant} `, `a${variant}a`);
      if (multiline) probes.push(`\n${variant}\n`);
    }
  }
  const matching = dedupeStrings(probes).filter((sample) => beforeRe.test(sample));
  return matching.length > 0 && matching.every((sample) => afterRe.test(sample));
};
