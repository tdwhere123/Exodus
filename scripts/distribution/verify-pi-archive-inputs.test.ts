import { rejects } from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, it } from "@effect/vitest";
import pins from "../../pins.json" with { type: "json" };
import { verifyPiArchiveInputs } from "./verify-pi-archive-inputs.ts";

const pin = pins.pi.artifacts["linux-x64"];
const installed = fileURLToPath(
  new URL(`../../apps/server/node_modules/${pin.package}/`, import.meta.url),
);
const chunks = Object.keys(pin.executionGuardInputs).map((name) =>
  join(dirname(pin.executableSubpath), name),
);
async function withStagedPi(run: (stage: string, root: string) => Promise<void>) {
  const stage = await mkdtemp(join(tmpdir(), "exodus-pi-inputs-"));
  try {
    const root = join(stage, "node_modules", pin.package);
    for (const file of ["package.json", pin.executableSubpath, ...chunks]) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await copyFile(join(installed, file), join(root, file));
    }
    return await run(stage, root);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

it("reports the reference target separately from actual win/mac/linux targets", async () => {
  await withStagedPi(async (stage) => {
    for (const target of [
      "win32-x64",
      "win32-arm64",
      "darwin-arm64",
      "darwin-x64",
      "linux-x64",
      "linux-arm64",
    ]) {
      assert.deepEqual(await verifyPiArchiveInputs(stage, target), {
        archiveTarget: target,
        referenceTarget: "linux-x64",
        inputsVerified: chunks.length + 1,
        version: pins.pi.version,
      });
    }
  });
});

it("rejects a changed package identity, version or bin even if the code bytes match", async () => {
  await withStagedPi(async (stage, root) => {
    const metadata = join(root, "package.json");
    const original = JSON.parse(await readFile(metadata, "utf8"));
    for (const change of [
      { name: "other-package" },
      { version: "0.0.0" },
      { bin: { pi: "different.js" } },
    ]) {
      await writeFile(metadata, JSON.stringify({ ...original, ...change }));
      await rejects(verifyPiArchiveInputs(stage, "win32-x64"), /package identity/);
    }
  });
});

it("checks the shipped entry and every required guard input, including mac/windows packages", async () => {
  await withStagedPi(async (stage, root) => {
    for (const file of [pin.executableSubpath, ...chunks]) {
      await writeFile(join(root, file), "invalid");
      await rejects(verifyPiArchiveInputs(stage, "darwin-arm64"), /differs from the source pin/);
      await copyFile(join(installed, file), join(root, file));
    }
    await rm(join(root, pin.executableSubpath));
    await rejects(verifyPiArchiveInputs(stage, "win32-x64"), /ENOENT/);
  });
});
