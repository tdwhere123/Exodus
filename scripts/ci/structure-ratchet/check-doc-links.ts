#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Read the tracked checkout in a one-shot CI gate.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const names = NodeChildProcess.execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard", "-z"],
  {
    encoding: "utf8",
  },
)
  .split("\0")
  .filter((path) => path.length > 0 && NodeFS.existsSync(path));
const tracked = new Set(names);
for (const path of names) {
  for (
    let directory = NodePath.posix.dirname(path);
    directory !== ".";
    directory = NodePath.posix.dirname(directory)
  )
    tracked.add(directory);
}
const documents = names.filter((path) => path.endsWith(".md"));
let errors = 0;
for (const path of documents) {
  let fence: string | null = null;
  for (const [index, line] of NodeFS.readFileSync(path, "utf8").split(/\r?\n/).entries()) {
    const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (fence === null) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    for (const match of line.matchAll(/\[[^\]\n]*\]\((<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const destination = match[1]!.replace(/^<|>$/g, "");
      if (/^(?:[#/]|[\w+-]+:)/.test(destination)) continue;
      const raw = destination.split(/[?#]/, 1)[0]!;
      if (!raw) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        console.error(path + ":" + (index + 1) + ": invalid link " + destination);
        errors++;
        continue;
      }
      const resolved = NodePath.posix
        .normalize(NodePath.posix.join(NodePath.posix.dirname(path), decoded))
        .replace(/\/$/, "");
      if (tracked.has(resolved)) continue;
      console.error(path + ":" + (index + 1) + ": missing " + resolved);
      errors++;
    }
  }
}
if (errors > 0) process.exitCode = 1;
else console.log("Checked relative file links in " + documents.length + " Markdown files.");
