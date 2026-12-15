// @effect-diagnostics nodeBuiltinImport:off -- exercise the distributed Node CLI in a clean author directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeReadline from "node:readline";
import type { DocumentPackage } from "@exodus/observation-core/documentPackage";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const decodeKey = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ publicKey: Schema.String })),
);
const encodeSource = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeOrigin = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ origin: Schema.String })),
);

export const startExtensionPublisher = Effect.fn("ExtensionPublisher.start")(function* (
  sources: readonly (
    | DocumentPackage
    | (Omit<DocumentPackage, "program"> & { program: { apiVersion: 1; typescript: string } })
  )[],
  signed = false,
) {
  const cwd = yield* Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sdk-author-"))),
    (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
  );
  const options = {
    cwd,
    env: { HOME: cwd, TMPDIR: cwd, PATH: NodePath.dirname(NodeProcess.execPath) },
  };
  const build = NodePath.resolve(
    import.meta.dirname,
    "../../../../scripts/exodus/extensions/build-sdk.mjs",
  );
  NodeChildProcess.execFileSync(NodeProcess.execPath, [build, "kit"], options);
  const sdk = "kit/exodus-sdk.mjs";
  const run = (...args: string[]) =>
    NodeChildProcess.execFileSync(NodeProcess.execPath, [sdk, ...args], options);
  const publicKey = signed
    ? (yield* decodeKey(run("keygen", "publisher.pem").toString()).pipe(Effect.orDie)).publicKey
    : undefined;
  for (const [index, source] of sources.entries()) {
    const output = index + ".json";
    NodeFS.writeFileSync(NodePath.join(cwd, "source.json"), encodeSource(source));
    run("typescript" in source.program ? "build-ts" : "build", "source.json", output);
    run("test", output);
    run("publish", output, "catalog");
  }
  const { child } = yield* Effect.acquireRelease(
    Effect.sync(() => ({
      child: NodeChildProcess.spawn(
        NodeProcess.execPath,
        [sdk, "serve", "catalog", ...(signed ? ["0", "publisher.pem"] : [])],
        options,
      ),
    })),
    ({ child }) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            child.once("exit", () => resolve());
            child.kill();
          }),
      ),
  );
  const port = yield* Effect.promise(async () => {
    const output = NodeReadline.createInterface({ input: child.stdout });
    try {
      const line = await output[Symbol.asyncIterator]().next();
      if (line.done) throw new Error("Publisher exited before serving its catalog");
      return new URL(decodeOrigin(line.value).origin).port;
    } finally {
      output.close();
    }
  });
  return {
    config: ConfigProvider.fromUnknown(
      publicKey
        ? {
            EXODUS_EXTENSION_CATALOG_URL: "http://127.0.0.1:" + port,
            EXODUS_EXTENSION_CATALOG_KEY: publicKey,
          }
        : { EXODUS_EXTENSION_CATALOG_PORT: port },
    ),
    withdraw: (id: string, version: string) => run("withdraw", id, version, "catalog"),
  };
});
