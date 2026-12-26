// @effect-diagnostics nodeBuiltinImport:off -- this test manages temporary CLI backup fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { BackupError } from "@exodus/contracts/host";
import * as NetService from "@exodus/shared/Net";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { makeBackupCommand } from "../../../../src/transport/cli/commands/backup.ts";
import { createInstallJournalRoot } from "../../../../src/platform/sqlite/backup/restoreInstall.ts";
import * as HostProcess from "@exodus/shared/HostProcess";

const runBackupCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      yield* Command.runWith(makeBackupCommand(1), { version: "0.0.0-test" })(args);
      const errorLines = yield* TestConsole.errorLines;
      return {
        exitCode: process.exitCode,
        stderr: errorLines.map(String).join("\n"),
      };
    } finally {
      process.exitCode = previousExitCode;
    }
  }).pipe(Effect.provide(Layer.mergeAll(TestConsole.layer, NodeServices.layer, NetService.layer)));

it("formats BackupError.message with code and detail", () => {
  const err = new BackupError({
    code: "ARCHIVE_INVALID",
    detail: "The archive header is corrupt.",
  });
  expect(err.message).toBe("ARCHIVE_INVALID: The archive header is corrupt.");
});

it.effect("refuses CLI export while a durable restore installation is unfinished", () =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "backup-cli-pending-")),
    );
    try {
      const baseDir = NodePath.join(root, "home");
      yield* Effect.promise(() => NodeFSP.mkdir(baseDir));
      yield* Effect.promise(() =>
        createInstallJournalRoot(baseDir, HostProcess.Platform.defaultValue()),
      );
      const output = NodePath.join(root, "backup.tar.gz");
      const result = yield* runBackupCli(["create", "--base-dir", baseDir, "--output", output]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("unfinished restore");
      expect(
        yield* Effect.promise(() =>
          NodeFSP.stat(output).then(
            () => false,
            (cause: NodeJS.ErrnoException) => {
              if (cause.code === "ENOENT") return true;
              throw cause;
            },
          ),
        ),
      ).toBe(true);
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
    }
  }),
);

it.effect(
  "prints code and detail for non-passphrase BackupError failures in backup create and verify",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-backup-cli-")),
      );
      try {
        const baseDir = NodePath.join(dir, "home");
        yield* Effect.promise(() => NodeFSP.mkdir(baseDir, { recursive: true }));

        // backup create inside home triggers PROTECTED_PATH
        const createResult = yield* runBackupCli([
          "create",
          "--base-dir",
          baseDir,
          "--output",
          NodePath.join(baseDir, "inside.exodus-backup.tar.gz"),
        ]);
        expect(createResult.exitCode).toBe(1);
        expect(createResult.stderr).toContain("PROTECTED_PATH:");

        // backup verify on a corrupt archive triggers ARCHIVE_INVALID
        const corruptArchive = NodePath.join(dir, "corrupt.exodus-backup.tar.gz");
        yield* Effect.promise(() => NodeFSP.writeFile(corruptArchive, "not-a-gzip-archive"));
        const verifyResult = yield* runBackupCli(["verify", "--archive", corruptArchive]);
        expect(verifyResult.exitCode).toBe(1);
        expect(verifyResult.stderr).toContain("ARCHIVE_INVALID:");
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(dir, { force: true, recursive: true }));
      }
    }),
);
