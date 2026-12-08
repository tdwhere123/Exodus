import { assert, it } from "@effect/vitest";
import { BotId, ProjectId } from "@exodus/contracts/protocol/identity";

import {
  LOCAL_TARGET_ENVIRONMENT,
  completionWakeForInitiator,
  hostGrantAllows,
  hostsVisibleToBot,
  resolveWorkPlacement,
  visibleHostProfiles,
  type HostGrantCoverage,
} from "@exodus/contracts/work";

const botId = BotId.make("bot-1");
const otherBot = BotId.make("bot-2");
const projectId = ProjectId.make("project-remote");

const grant = (overrides: Partial<HostGrantCoverage>): HostGrantCoverage => ({
  botId,
  environmentId: "remote-host",
  projectId: null,
  capabilityCeiling: ["read", "dispatch"],
  status: "active",
  ...overrides,
});

const hosts = [
  {
    environmentId: "local",
    projects: [{ projectId: "local-project" }],
    resources: { pressure: "elevated", heavyAdmissionFreeSlots: 1 },
  },
  {
    environmentId: "remote-host",
    projects: [{ projectId }, { projectId: "other-project" }],
    resources: { pressure: "critical", heavyAdmissionFreeSlots: 0 },
  },
  {
    environmentId: "hidden-host",
    projects: [{ projectId: "secret" }],
    resources: { pressure: "normal", heavyAdmissionFreeSlots: 2 },
  },
];

it("keeps local hosts and granted remotes, and filters unauthorized projects", () => {
  const visible = visibleHostProfiles(hosts, [grant({ projectId })], botId);
  assert.deepEqual(
    visible.map((host) => host.environmentId),
    ["local", "remote-host"],
  );
  assert.deepEqual(
    visible[1]?.projects.map((project) => project.projectId),
    [projectId],
  );
  assert.equal(visible[1]?.resources.pressure, "critical");
  assert.deepEqual(
    hostsVisibleToBot(hosts, [grant({ status: "revoked" })], botId).map(
      (host) => host.environmentId,
    ),
    ["local"],
  );
  assert.equal(
    hostGrantAllows([grant({ projectId: null })], botId, "remote-host", null, "dispatch"),
    true,
  );
  assert.equal(
    hostGrantAllows([grant({ projectId })], otherBot, "remote-host", projectId, "read"),
    false,
  );
});

it("lets an explicit target win over a Fork focus and defaults to local", () => {
  const focus = {
    bindingId: "bind-fork" as never,
    defaultTargetEnvironmentId: "remote-host" as never,
    defaultRemoteProjectId: projectId,
    updatedAt: "2026-12-05T00:00:00.000Z" as never,
  };
  assert.equal(resolveWorkPlacement({ forkFocus: focus }).targetEnvironmentId, "remote-host");
  assert.equal(
    resolveWorkPlacement({
      targetEnvironmentId: LOCAL_TARGET_ENVIRONMENT,
      forkFocus: focus,
    }).remoteProjectId,
    null,
  );
  assert.equal(resolveWorkPlacement({}).targetEnvironmentId, LOCAL_TARGET_ENVIRONMENT);
  assert.equal(completionWakeForInitiator("bot"), "origin");
  assert.equal(completionWakeForInitiator("automation"), "never");
  assert.equal(completionWakeForInitiator("workflow_step"), "never");
});
