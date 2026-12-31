import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { matchesAnyGlob } from "./structureGlobs.mjs";
import { createCollector } from "./structureRules.mjs";
export { regexPreservesPattern } from "./structure-ratchet/regexInclusion.mjs";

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

// Inspect Git paths, including directory prefixes, before a case-insensitive checkout can hide aliases.
export const evaluateCaseCollisions = (files) => {
  const aliases = new Map();
  for (const file of [...new Set(files.filter(Boolean))].sort()) {
    const parts = file.split("/");
    for (let end = 1; end <= parts.length; end += 1) {
      const entry = parts.slice(0, end).join("/");
      const key = entry.toLowerCase();
      const names = aliases.get(key) ?? new Set();
      names.add(entry);
      aliases.set(key, names);
    }
  }
  const findings = [];
  const add = createCollector(findings, "case-collisions");
  for (const names of aliases.values()) {
    if (names.size < 2) continue;
    const paths = [...names].sort();
    add("error", paths[0], `Case-insensitive path collision: ${paths.join(" <> ")}`, {
      details: { paths },
    });
  }
  return findings;
};
