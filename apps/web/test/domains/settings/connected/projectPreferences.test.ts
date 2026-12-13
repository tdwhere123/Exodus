import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import {
  ClientServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@exodus/contracts/host";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { resolveProjectSettings, resolveWorktreeCleanup } from "@exodus/shared/projectSettings";
import { applyServerSettingsPatch } from "@exodus/shared/serverSettings";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { mapProjectsFromState } from "~/domains/settings/connected/settingsProjection";

const encode = Schema.encodeSync(ClientServerSettingsPatch);
const decode = Schema.decodeSync(ClientServerSettingsPatch);

it("shows project choices and effective cleanup across atomic edits, storage fallback and host inheritance", () => {
  const environmentId = EnvironmentId.make("laptop");
  const projectId = ProjectId.make("active");
  const project = {
    id: projectId,
    environmentId,
    title: "My project",
    workspaceRoot: "/repo",
  } as EnvironmentProject;
  const read = (serverSettings: ServerSettings | null) =>
    mapProjectsFromState({ environmentId, projects: [project], serverSettings }).folders[0]
      ?.preferences;
  expect(read(null)).toBeUndefined();
  const host = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    responseStreamingMode: "turn",
    storageCleanup: { worktreeAfterDays: 23 },
    worktreeCleanup: { mode: "off" },
  });
  const edit = (
    settings: ServerSettings,
    setProjectPreference: NonNullable<ServerSettingsPatch["setProjectPreference"]>,
  ) => {
    const encoded = encode({ setProjectPreference });
    return applyServerSettingsPatch(settings, decode(encoded));
  };
  expect(read(host)).toMatchObject({
    projectId,
    reply: "inherit",
    hostReply: "turn",
    cleanup: "inherit",
    hostCleanup: "off",
    rules: { worktreeAfterDays: null },
  });
  const reply = edit(host, { projectId, key: "responseStreamingMode", value: "paragraph" });
  const storage = edit(reply, { projectId, key: "worktreeCleanup", value: null });
  expect(read(storage)).toMatchObject({
    reply: "paragraph",
    cleanup: "storage",
    rules: { worktreeAfterDays: 23 },
  });
  expect(read(storage)?.reply).toBe(
    resolveProjectSettings(storage, projectId).settings.responseStreamingMode,
  );
  const custom = edit(storage, {
    projectId,
    key: "worktreeCleanup",
    value: { mode: "custom", rules: { worktreeAfterDays: 5 } },
  });
  const reset = edit(custom, { projectId, key: "responseStreamingMode", value: "inherit" });
  expect(read(reset)).toMatchObject({
    reply: "inherit",
    cleanup: "custom",
    rules: { worktreeAfterDays: 5 },
  });
  expect(read(reset)?.rules).toEqual(resolveWorktreeCleanup(reset, projectId));
  expect(read(edit(reset, { projectId, key: "worktreeCleanup", value: "inherit" }))).toEqual(
    read(host),
  );
});
