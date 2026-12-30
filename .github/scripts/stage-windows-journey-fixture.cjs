const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");

// Copy the locked dependency itself, not the workspace's package-manager link
// or a path that still requires checkout access by the disposable user.
function stageWindowsJourneyFixture(checkout, inputs) {
  assert.ok(path.isAbsolute(checkout) && path.isAbsolute(inputs));
  const server = createRequire(path.join(checkout, "apps", "server", "package.json"));
  const scripts = createRequire(path.join(checkout, "scripts", "package.json"));
  const packageRoot = path.dirname(fs.realpathSync(server.resolve("playwright-core/package.json")));
  const destination = path.join(inputs, "node_modules", "playwright-core");
  fs.cpSync(packageRoot, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter: (from) => {
      assert.ok(!fs.lstatSync(from).isSymbolicLink());
      return true;
    },
  });

  // Export only the Main HTTP journey, not the unrelated Codex WebSocket
  // fixture, its package loader or optional native dependencies. Fail staging
  // if that self-contained boundary ever changes.
  const result = scripts("esbuild").buildSync({
    stdin: {
      contents:
        'export { installedMainPrompt, installedMainCardText, installedMainRequestCount, startInstalledMainTools, verifyInstalledMainTools } from "./apps/server/test/testkit/model/installedMainTools.ts";',
      resolveDir: checkout,
    },
    absWorkingDir: checkout,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node26",
    outfile: path.join(inputs, "local-model-endpoint.mjs"),
    metafile: true,
    write: false,
  });
  const [bundle] = Object.values(result.metafile.outputs);
  assert.ok(
    bundle && bundle.imports.every((item) => item.external && item.path.startsWith("node:")),
  );
  fs.writeFileSync(result.outputFiles[0].path, result.outputFiles[0].contents, { flag: "wx" });
}

if (require.main === module) {
  stageWindowsJourneyFixture(process.cwd(), process.argv[2]);
}

module.exports = { stageWindowsJourneyFixture };
