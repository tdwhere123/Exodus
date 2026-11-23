import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  ExecutionSnapshot,
  ExplicitPiModelSelection,
  StartValidationFailure,
} from "./execution.ts";

const decodeSnapshot = Schema.decodeSync(ExecutionSnapshot);
const encodeSnapshot = Schema.encodeSync(ExecutionSnapshot);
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
