// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - Standalone CI coverage check using native Vitest discovery.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const isolatedBrowserFiles = [
  "test/performance/architectureBaseline.browser.test.tsx",
  "test/gallery/DomainCratesExhibit.browser.test.tsx",
] as const;

export function assertBrowserFileCoverage(input: {
  readonly full: readonly string[];
  readonly ordinary: readonly string[];
  readonly isolated: readonly (readonly string[])[];
}) {
  NodeAssert.ok(input.full.length > 0, "No browser files discovered");
  NodeAssert.equal(input.isolated.length, isolatedBrowserFiles.length);
  for (const [index, expected] of isolatedBrowserFiles.entries()) {
    NodeAssert.deepEqual(input.isolated[index], [expected]);
  }
  const actual = [...input.ordinary, ...input.isolated.flat()];
  NodeAssert.equal(
    new Set(input.full).size,
    input.full.length,
    "Duplicate discovered browser file",
  );
  NodeAssert.equal(new Set(actual).size, actual.length, "Overlapping ordinary/isolated coverage");
  NodeAssert.deepEqual(
    [...actual].sort(),
    [...input.full].sort(),
    "Incomplete or unexpected browser coverage",
  );
}

function run() {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const vp = NodeURL.fileURLToPath(import.meta.resolve("vite-plus/bin"));
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-browser-coverage-"));
  try {
    function list(label: string, args: readonly string[]) {
      const output = NodePath.join(temp, `${label}.json`);
      NodeChildProcess.execFileSync(
        process.execPath,
        [vp, "test", "list", "--project", "browser", "--filesOnly", `--json=${output}`, ...args],
        { cwd: root, stdio: "inherit" },
      );
      const rows: unknown = JSON.parse(NodeFS.readFileSync(output, "utf8"));
      if (!Array.isArray(rows)) throw new Error("Invalid browser discovery report");
      return rows.map((row: unknown) => {
        if (
          typeof row !== "object" ||
          row === null ||
          !("file" in row) ||
          typeof row.file !== "string" ||
          !NodePath.isAbsolute(row.file)
        )
          throw new Error("Invalid discovered browser file");
        const relative = NodePath.relative(root, row.file);
        if (
          !relative ||
          relative === ".." ||
          relative.startsWith(`..${NodePath.sep}`) ||
          NodePath.isAbsolute(relative)
        )
          throw new Error("Discovered browser file outside web project");
        return relative.replaceAll("\\", "/");
      });
    }
    const full = list("full", []);
    const ordinary = list(
      "ordinary",
      isolatedBrowserFiles.flatMap((file) => ["--exclude", file]),
    );
    const isolated = isolatedBrowserFiles.map((file, index) => list(`isolated-${index}`, [file]));
    assertBrowserFileCoverage({ full, ordinary, isolated });
    console.log(
      `Verified ${full.length} browser files: ${ordinary.length} ordinary + ${isolated.length} isolated; no overlaps or omissions.`,
    );
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}
if (import.meta.main) run();
