import * as NodeChildProcess from "node:child_process";

const git = (args, options = {}) =>
  NodeChildProcess.execFileSync("git", args, { maxBuffer: 128 * 1024 * 1024, ...options });

const source =
  /\.(?:[cm]?[jt]sx?|rs|c|cc|cpp|h|hpp|m|mm|swift|go|py|sh|ps1|css|scss|qml|zig|html)$/i;
const sourceRoot = /^(?:apps|packages|native)\/.+\/src\//;
const support =
  /(?:^|\/)(?:__tests__|tests?|testkit|fixtures?|mocks?|__mocks__|gallery|testing|benchmarks?|examples?)(?:\/|$)|(?:\.test|\.spec|_tests?)\.[^.]+$/i;
const generated =
  /(?:^|\/)(?:__generated__|generated|gen)(?:\/|$)|\.generated\.[^.]+$|\.d\.[cm]?ts$/i;

function bucket(path) {
  if (path.startsWith("patches/") && path.endsWith(".patch")) return "upstreamPatches";
  if (/\.(?:tgz|tar\.gz|zip)$/i.test(path)) return "bundledArchives";
  if (!source.test(path)) return null;
  if (support.test(path)) return "testsAndExamples";
  if (generated.test(path)) return "generatedAndDeclarations";
  if (/^(?:apps\/mobile|packages\/connect)(?:\/|$)/.test(path)) return "deferredMobileConnect";
  if (sourceRoot.test(path)) return "desktopProduction";
  if (path.startsWith("scripts/")) return "buildAndOperationalScripts";
  return /^(?:apps|packages|native)\//.test(path) ? "workspaceOutsideSource" : null;
}

function countLines(data) {
  if (!data.length) return 0;
  let lines = data[data.length - 1] === 10 ? 0 : 1;
  for (const byte of data) if (byte === 10) lines += 1;
  return lines;
}

function measure(rev) {
  const sha = git(["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`], {
    encoding: "utf8",
  }).trim();
  const entries = git(["ls-tree", "-r", "-z", sha], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, type, oid] = entry.slice(0, tab).split(" ");
      const path = entry.slice(tab + 1);
      const group = bucket(path);
      return type === "blob" && mode !== "120000" && group ? [{ oid, path, group }] : [];
    });
  const blobBatch = git(["cat-file", "--batch"], {
    input: entries.map(({ oid }) => `${oid}\n`).join(""),
  });
  const totals = {};
  const productionByWorkspace = {};
  let offset = 0;
  const add = (target, key, bytes, lines) => {
    const previous = (target[key] ??= { files: 0, bytes: 0, lines: 0 });
    previous.files += 1;
    previous.bytes += bytes;
    previous.lines += lines;
  };
  for (const { oid, path, group } of entries) {
    const newline = blobBatch.indexOf(10, offset);
    if (newline < 0) throw new Error("Incomplete git blob header");
    const [received, type, rawSize] = blobBatch.toString("ascii", offset, newline).split(" ");
    const size = Number(rawSize);
    const start = newline + 1;
    const end = start + size;
    if (received !== oid || type !== "blob" || !Number.isSafeInteger(size) || blobBatch[end] !== 10)
      throw new Error(`Invalid git blob for ${path}`);
    const lines = group === "bundledArchives" ? 0 : countLines(blobBatch.subarray(start, end));
    add(totals, group, size, lines);
    if (group === "desktopProduction")
      add(productionByWorkspace, path.split("/").slice(0, 2).join("/"), size, lines);
    offset = end + 1;
  }
  return { sha, totals, productionByWorkspace };
}

const revisions = process.argv.slice(2);
if (revisions.length > 2)
  throw new Error("Usage: node measure-p1-p2-maintenance.mjs [base] [candidate]");
const results = (revisions.length ? revisions : ["HEAD"]).map(measure);
const [baseline, candidate] = results;
const delta = candidate
  ? Object.fromEntries(
      [...new Set([...Object.keys(baseline.totals), ...Object.keys(candidate.totals)])]
        .sort()
        .map((key) => [
          key,
          Object.fromEntries(
            ["files", "bytes", "lines"].map((metric) => [
              metric,
              (candidate.totals[key]?.[metric] ?? 0) - (baseline.totals[key]?.[metric] ?? 0),
            ]),
          ),
        ]),
    )
  : undefined;
console.log(JSON.stringify({ baseline, ...(candidate ? { candidate, delta } : {}) }, null, 2));
