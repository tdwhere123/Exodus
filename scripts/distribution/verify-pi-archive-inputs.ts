import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import pins from "../../pins.json" with { type: "json" };

type PiPin = (typeof pins.pi.artifacts)["linux-x64"];

/** Build-time content verification only; a byte match does not enable an OS transport. */
export async function verifyPiArchiveInputs(stage: string, archiveTarget: string) {
  const candidate = Object.entries<PiPin>(pins.pi.artifacts).find(
    ([target]) => target === archiveTarget,
  );
  // All current targets distribute the same npm JS. An unpinned target can still ship the
  // shell and other services, but must not imply it has been admitted by the guarded runner.
  const [referenceTarget, pin] = candidate ?? ["linux-x64", pins.pi.artifacts["linux-x64"]];
  const root = join(await realpath(stage), "node_modules", pin.package);

  async function stagedBytes(file: string) {
    if (relative(file, await realpath(file)) !== "" || !(await stat(file)).isFile()) {
      throw new Error(`Pi archive input is not a staged regular file: ${file}`);
    }
    return readFile(file);
  }

  const metadata: unknown = JSON.parse(
    (await stagedBytes(join(root, "package.json"))).toString("utf8"),
  );
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("name" in metadata) ||
    metadata.name !== pin.package ||
    !("version" in metadata) ||
    metadata.version !== pins.pi.version ||
    !("bin" in metadata) ||
    typeof metadata.bin !== "object" ||
    metadata.bin === null ||
    !("pi" in metadata.bin) ||
    metadata.bin.pi !== pin.executableSubpath
  )
    throw new Error(
      `Unexpected staged Pi package identity, version, or CLI entry: ${archiveTarget}`,
    );

  const entry = join(root, pin.executableSubpath);
  const inputs = [
    [entry, pin.sha256],
    ...Object.entries(pin.executionGuardInputs).map(
      ([name, hash]) => [join(dirname(entry), name), hash] as const,
    ),
  ] as const;
  for (const [file, expected] of inputs) {
    const actual = createHash("sha256")
      .update(await stagedBytes(file))
      .digest("hex");
    if (actual !== expected)
      throw new Error(`Staged Pi input differs from the source pin: ${file}`);
  }
  return {
    archiveTarget,
    referenceTarget,
    inputsVerified: inputs.length,
    version: pins.pi.version,
  };
}
