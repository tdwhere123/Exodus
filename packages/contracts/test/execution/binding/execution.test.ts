import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  ActualExecutionAdoption,
  ExecutionSnapshot,
  ExplicitPiModelSelection,
  StartValidationFailure,
} from "../../../src/execution/binding/execution.ts";

const decodeSnapshot = Schema.decodeUnknownSync(ExecutionSnapshot);
const encodeSnapshot = Schema.encodeSync(ExecutionSnapshot);
const decodeAdoption = Schema.decodeUnknownSync(ActualExecutionAdoption);
const encodeAdoption = Schema.encodeSync(ActualExecutionAdoption);
const decodeExplicitSelection = Schema.decodeUnknownSync(ExplicitPiModelSelection);
const decodeStartFailure = Schema.decodeSync(StartValidationFailure);
const encodeStartFailure = Schema.encodeSync(StartValidationFailure);

it("round-trips a frozen snapshot with reserved persona versions", () => {
  const input = {
    snapshotId: "snapshot",
    bindingId: "binding",
    bindingGeneration: 2,
    conversationId: "main",
    projectId: null,
    t3ThreadId: "thread",
    workspaceIdentity: {
      cwd: "/scratch",
      cwdSource: "worktreePath",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: { instanceId: "any-pi-instance", model: "local/model", effort: "off" },
    allowedToolIds: ["read"],
    toolPolicyRevision: 1,
    allowedSkillIds: [],
    personaVersionRefs: {
      publicBaselineVersion: null,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    },
    createdAt: "2025-03-04T00:00:00.000Z",
  } as const;
  const snapshot = decodeSnapshot(input);
  expect(encodeSnapshot(snapshot)).toEqual(input);
  expect(() => decodeSnapshot({ ...input, bindingGeneration: 0 })).toThrow();
  expect(() => decodeSnapshot({ ...input, allowedSkillIds: [" "] })).toThrow();
});

it("rejects inherited Pi model and effort at the snapshot boundary", () => {
  const selection = { instanceId: "pi-local", model: "local/model", effort: "xhigh" };
  expect(decodeExplicitSelection(selection)).toEqual(selection);
  expect(() => decodeExplicitSelection({ ...selection, model: "default" })).toThrow();
  expect(() => decodeExplicitSelection({ ...selection, effort: null })).toThrow();
  expect(() => decodeExplicitSelection({ ...selection, effort: "unknown" })).toThrow();
  expect(() =>
    decodeExplicitSelection({ model: selection.model, effort: selection.effort }),
  ).toThrow();
});

it("round-trips a structured start failure", () => {
  const input = {
    _tag: "StartValidationFailure",
    snapshotId: "snapshot",
    reason: "multi_root_degraded",
  } as const;
  expect(encodeStartFailure(decodeStartFailure(input))).toEqual(input);
});

it("validates detached worker snapshots and per-field adoption provenance", () => {
  const detachedSnapshot = {
    snapshotId: "snapshot-worker",
    bindingId: "binding-worker",
    bindingGeneration: 1,
    conversationId: null,
    projectId: null,
    t3ThreadId: "thread-worker",
    workspaceIdentity: {
      cwd: "/scratch",
      cwdSource: "override",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: { instanceId: "pi-local", model: "local/model", effort: "low" },
    allowedToolIds: ["read_file"],
    toolPolicyRevision: 2,
    allowedSkillIds: [],
    personaVersionRefs: {
      publicBaselineVersion: 1,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    },
    origin: { kind: "automation", deliveryId: "obs-del-1" },
    disclosures: [
      {
        disclosureId: "disc-1",
        sourceId: "src-1",
        sourceRevision: 1,
        subscriptionId: null,
        expiresAt: null,
        revision: 1,
      },
    ],
    sourceDependencies: [{ sourceId: "src-1", revision: 1 }],
    automationGrant: {
      grantId: "grant-1",
      grantRevision: 1,
      actionVersion: 1,
      causalRootId: "root-1",
      causalParentId: null,
      causalDepth: 0,
      runtimeCeiling: { maxRuntimeMode: "auto-accept-edits" },
    },
    toolCeilingRevision: 2,
    runtimeCeiling: { maxRuntimeMode: "auto-accept-edits", allowNetwork: false },
    audience: { kind: "restricted_work", workItemId: "work-1" },
    createdAt: "2025-03-04T00:00:00.000Z",
  } as const;
  expect(encodeSnapshot(decodeSnapshot(detachedSnapshot))).toEqual(detachedSnapshot);
  expect(() => decodeSnapshot({ ...detachedSnapshot, origin: null })).toThrow();
  expect(() => decodeSnapshot({ ...detachedSnapshot, audience: null })).toThrow();
  expect(() =>
    decodeSnapshot({
      ...detachedSnapshot,
      disclosures: [
        {
          disclosureId: "disc-bad",
          sourceId: "src-1",
          sourceRevision: 1,
          subscriptionId: "sub-1",
          expiresAt: null,
          revision: 1,
        },
      ],
    }),
  ).toThrow();

  const adoption = {
    snapshotId: "snapshot-worker",
    runId: "run-1",
    observedAt: "2025-03-04T00:00:00.000Z",
    modelSelection: { instanceId: "pi-local", model: "local/model", effort: "low" },
    workspaceIdentity: {
      cwd: "/scratch",
      cwdSource: "override",
      trackedRoots: [],
      extraRoots: [],
    },
    multiRootDegraded: false,
    toolPolicyRevision: 2,
    skillIds: [],
    runtimeContainment: "cgroup",
    provenance: {
      modelSelection: "provider_observed",
      workspaceIdentity: "resolved",
      multiRootDegraded: "host_enforced",
      toolPolicyRevision: "requested",
      skills: "provider_observed",
      runtimeContainment: "host_enforced",
    },
    discrepancies: [],
  } as const;
  expect(encodeAdoption(decodeAdoption(adoption))).toEqual(adoption);
  expect(() =>
    decodeAdoption({
      ...adoption,
      skillIds: null,
      provenance: { ...adoption.provenance, skills: "provider_observed" },
    }),
  ).toThrow();
  expect(() =>
    decodeAdoption({
      ...adoption,
      provenance: { ...adoption.provenance, runtimeContainment: "unknown" },
    }),
  ).toThrow();
});
