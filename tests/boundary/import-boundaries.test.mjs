import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "node_modules") continue;
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|cjs|json)$/.test(name)) out.push(p);
  }
  return out;
}

function read(rel) {
  return readFileSync(path.join(repoRoot, rel), "utf8");
}

const PI_IMPORT =
  /from\s+["'][^"']*pi-durable[^"']*["']|require\(\s*["'][^"']*pi-durable[^"']*["']\s*\)|@earendil-works\/pi/;
const ELECTRON_IMPORT =
  /from\s+["']electron["']|require\(\s*["']electron["']\s*\)/;

const RENDERER_FORBIDDEN = [
  /\bfrom\s+["']node:fs["']/,
  /\bfrom\s+["']node:fs\/promises["']/,
  /\bfrom\s+["']fs["']/,
  /\bfrom\s+["']fs\/promises["']/,
  /\bfrom\s+["']node:path["']/,
  /\bfrom\s+["']path["']/,
  /\bfrom\s+["']node:child_process["']/,
  /\bfrom\s+["']child_process["']/,
  /\bfrom\s+["']node:net["']/,
  /\bfrom\s+["']better-sqlite3["']/,
  /\bfrom\s+["']sqlite3["']/,
  /\bfrom\s+["']keytar["']/,
  /\bfrom\s+["']@earendil-works\/pi/,
  /require\(\s*["']fs["']/,
  /require\(\s*["']node:fs["']/,
  /\bprocess\.binding\b/,
];

test("contracts package.json has no pi or electron dependencies", () => {
  const pkg = JSON.parse(read("packages/contracts/package.json"));
  const all = {
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.peerDependencies,
    ...pkg.optionalDependencies,
  };
  for (const name of Object.keys(all ?? {})) {
    assert.notEqual(name, "electron");
    assert.ok(!name.includes("pi-durable"), `forbidden dep: ${name}`);
    assert.ok(!name.startsWith("@earendil-works/pi"), `forbidden dep: ${name}`);
  }
});

test("contracts sources do not import Pi or Electron", () => {
  const files = walk(path.join(repoRoot, "packages/contracts/src"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(PI_IMPORT.test(text), false, file);
    assert.equal(ELECTRON_IMPORT.test(text), false, file);
  }
});

test("renderer sources do not import Pi and avoid Node file/secret/DB APIs", () => {
  const files = walk(path.join(repoRoot, "apps/desktop/renderer"));
  assert.ok(files.length > 0);
  for (const file of files) {
    if (file.endsWith(".html")) continue;
    const text = readFileSync(file, "utf8");
    assert.equal(PI_IMPORT.test(text), false, file);
    for (const re of RENDERER_FORBIDDEN) {
      assert.equal(re.test(text), false, `${file} matched ${re}`);
    }
  }
});

test("runtime bootstrap does not import Pi", () => {
  const text = read("apps/runtime/src/bootstrap.ts");
  assert.equal(PI_IMPORT.test(text), false);
});

test("Pi imports are confined to apps/runtime/src/pi/**", () => {
  const roots = [
    path.join(repoRoot, "apps/runtime/src"),
    path.join(repoRoot, "packages"),
    path.join(repoRoot, "apps/desktop"),
  ];
  const allowedPrefix = path.join(repoRoot, "apps/runtime/src/pi") + path.sep;
  const offenders = [];
  for (const root of roots) {
    for (const file of walk(root)) {
      if (file.startsWith(allowedPrefix)) continue;
      if (file.includes(`${path.sep}node_modules${path.sep}`)) continue;
      if (file.includes(`${path.sep}dist${path.sep}`)) continue;
      const text = readFileSync(file, "utf8");
      if (PI_IMPORT.test(text)) offenders.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(offenders, [], `Pi imports outside adapter: ${offenders.join(", ")}`);
});

test("renderer tsconfig does not include Node types", () => {
  const ts = JSON.parse(read("apps/desktop/tsconfig.renderer.json"));
  const types = ts.compilerOptions?.types ?? null;
  assert.deepEqual(types, []);
  const libs = ts.compilerOptions?.lib ?? [];
  assert.ok(libs.includes("DOM"));
  assert.ok(!libs.some((l) => String(l).toLowerCase().includes("node")));
});


test("preload exposes no secret or credential APIs", () => {
  const text = read("apps/desktop/preload/index.ts");
  assert.equal(/apiKey|keytar|credential|localAuth|secret/i.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), false);
  assert.match(text, /exposeInMainWorld\(\s*["']exodusDesktop["']/);
  assert.doesNotMatch(text, /exposeInMainWorld\([\s\S]*apiKey/);
});

test("desktop main auth-channel module does not import into renderer or preload", () => {
  const preload = read("apps/desktop/preload/index.ts");
  const rendererFiles = walk(path.join(repoRoot, "apps/desktop/renderer"));
  assert.equal(preload.includes("auth-channel"), false);
  for (const file of rendererFiles) {
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes("auth-channel"), false, file);
    assert.equal(/local-auth|apiKey|credentialsVault/i.test(text), false, file);
  }
});

test("workspace-search package has no Pi dependencies and sources stay Pi-free", () => {
  const pkg = JSON.parse(read("packages/workspace-search/package.json"));
  const all = {
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.peerDependencies,
    ...pkg.optionalDependencies,
  };
  for (const name of Object.keys(all ?? {})) {
    assert.ok(!name.includes("pi-durable"), `forbidden dep: ${name}`);
    assert.ok(!name.startsWith("@earendil-works/pi"), `forbidden dep: ${name}`);
  }
  const files = walk(path.join(repoRoot, "packages/workspace-search/src"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(PI_IMPORT.test(text), false, file);
  }
});

