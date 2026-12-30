import { expect, it, vi } from "@effect/vitest";
import { ManageSkillPackageCommand, type ManageSkillPackagePayload } from "@exodus/contracts/bot";
import { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import * as skills from "@exodus/shared/exodusSkills";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  readBotSkillInputs,
  resolveBotSkills,
  setBotSkillEnabledInTx,
  setBotSkillsConfigInTx,
} from "../../../src/bot/identity/botSkills.ts";
import { manageSkillPackageInTx } from "../../../src/bot/identity/managedSkills.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { hasManagedSkillFiles } from "../../../src/host/settings/managedSkillPackages.ts";
import { botId, seedMainBot } from "../../access/session/Authorization.testkit.ts";

const manage = (payload: ManageSkillPackagePayload, version?: number) =>
  manageSkillPackageInTx({
    requestId: RequestId.make(payload.operation),
    expectedVersion: version === undefined ? null : EntityVersion.make(version),
    command: ManageSkillPackageCommand,
    payload,
  });

it.effect(
  "keeps text skills and lets a Bot retire a native grant after moving to a text-only host",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* seedMainBot();

      // Substitute only the reviewed artifact. Exercise the real package, grant and catalog queries.
      const document = "---\nname: do-it-core\ndescription: Fixture\n---\nNative text";
      const digest = "c".repeat(64);
      const piPackage = {
        files: [{ path: "skills/do-it-core/SKILL.md", contents: document }],
        digest,
        acceptNativeHooks: true as const,
      };
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(skills, "reviewedPiPackage").mockReturnValue({
            digest,
            document,
            release: "0.20.0",
            components: {
              name: "@tdwhere/do-it-pi",
              skills: ["do-it-core"],
              references: [],
              prompts: [],
              extensions: ["extensions/index.ts"],
              hooks: ["session_start"],
              disabledFeatures: [],
            },
          }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      const install = manage({ operation: "install", document, piPackage });
      const hasFiles = hasManagedSkillFiles(sql, botId);
      const skillId = yield* Effect.gen(function* () {
        const id = (yield* install).value!.skillId;
        yield* manage({ operation: "enable", skillId: id }, 1);
        yield* setBotSkillEnabledInTx({
          botId,
          skillId: id,
          enabled: true,
          automation: true,
          expectedVersion: null,
        });
        expect(yield* hasFiles).toBe(true);
        return id;
      }).pipe(Effect.provideService(HostProcess.Platform, "linux"));

      const invalid = { _tag: "configuration_unavailable" };
      expect(yield* hasFiles).toBe(false);
      expect(yield* Effect.flip(install)).toEqual(invalid);
      expect(yield* Effect.flip(manage({ operation: "enable", skillId }, 2))).toEqual(invalid);
      expect(
        yield* Effect.flip(manage({ operation: "upgrade", skillId, document, piPackage }, 2)),
      ).toEqual(invalid);
      const toggle = { botId, skillId, expectedVersion: EntityVersion.make(1) };
      expect(yield* Effect.flip(setBotSkillEnabledInTx({ ...toggle, enabled: true }))).toEqual({
        _tag: "target_invalidated",
      });

      const markdown = "---\nname: notes\ndescription: Notes\n---\nRead the guide.";
      const text = (yield* manage({ operation: "install", document: markdown })).value!;
      expect(text).toMatchObject({ source: "local_markdown", supported: true });
      const files = [{ path: "references/guide.md", contents: "Guide contents" }];
      const folder = (yield* manage(
        {
          operation: "upgrade",
          skillId: text.skillId,
          document: markdown,
          directory: { files, digest: skills.managedSkillDigest(markdown, files) },
        },
        1,
      )).value!;
      expect(folder).toMatchObject({ source: "local_directory", supported: true });
      yield* manage({ operation: "enable", skillId: folder.skillId }, 1);
      yield* setBotSkillEnabledInTx({
        botId,
        skillId: folder.skillId,
        enabled: true,
        expectedVersion: null,
      });
      expect(yield* hasFiles).toBe(true);
      const inputs = yield* readBotSkillInputs(botId);
      const resolved = resolveBotSkills({ discovered: [], ...inputs, targetProjectId: null });
      expect(resolved.allowedSkillIds).toEqual([folder.skillId]);
      const batch = (enabled: boolean) =>
        setBotSkillsConfigInTx({
          botId,
          expectedVersion: null,
          skills: [
            { skillId, enabled },
            { skillId: folder.skillId, enabled: true },
          ],
        });
      expect(yield* Effect.flip(batch(true))).toEqual({ _tag: "target_invalidated" });
      expect((yield* batch(false)).configs[0]).toMatchObject({
        skillId,
        enabled: false,
        automation: false,
      });
      expect(
        (yield* setBotSkillEnabledInTx({
          ...toggle,
          expectedVersion: EntityVersion.make(2),
          enabled: false,
        })).changes,
      ).toEqual([]);
      yield* manage({ operation: "disable", skillId }, 2);
      yield* manage({ operation: "remove", skillId }, 3);
      expect((yield* readBotSkillInputs(botId)).managed).toHaveLength(1);
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Architecture, "x64"),
    ),
);
