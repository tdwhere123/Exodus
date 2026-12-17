import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  MilestoneDeepLinkOpenRequest,
  RESOURCE_REF_KINDS,
  ResourceRef,
  ResourceRefResolution,
  type ResourceRefKind,
} from "../../../src/protocol/resource-ref/notifications.ts";

const canonicalSamples: Record<ResourceRefKind, unknown> = {
  matter: { kind: "matter", matterId: "matter-1" },
  "daily-files": { kind: "daily-files" },
  conversation: {
    kind: "conversation",
    conversationId: "conv-main-1",
    presentation: "timeline",
  },
  contacts: {
    kind: "contacts",
  },
  "bot-profile": {
    kind: "bot-profile",
    botId: "bot-1",
  },
  attention: {
    kind: "attention",
  },
  "activity-feed": {
    kind: "activity-feed",
    filter: {
      botId: "bot-1",
      projectId: "proj-1",
      subscriptionId: "sub-1",
      sourceKind: "webhook",
      botlessOnly: false,
    },
  },
  "background-work": {
    kind: "background-work",
    filter: {
      workItemId: "wi-1",
      responsibleBotId: "bot-1",
      status: "waiting",
    },
  },
  automation: {
    kind: "automation",
    ruleId: "rule-1",
  },
  file: {
    kind: "file",
    projectId: "proj-1",
    path: "src/exodus/notifications.ts",
    revealLine: 42,
  },
  diff: {
    kind: "diff",
    projectId: "proj-1",
    scope: {
      kind: "turn_range",
      conversationId: "conv-main-1",
      fromTurnCount: 1,
      toTurnCount: 3,
    },
  },
  git: {
    kind: "git",
    projectId: "proj-1",
  },
  terminal: {
    kind: "terminal",
    terminalId: "term-1",
  },
  preview: {
    kind: "preview",
    sessionId: "tab-1",
  },
  artifact: {
    kind: "artifact",
    artifactId: "artifact-1",
    sourceId: "src-1",
    viewId: "view-1",
    workItemId: "wi-1",
  },
  pr: {
    kind: "pr",
    projectId: "proj-1",
    repository: "acme/exodus",
    number: 17,
    host: "github.com",
  },
  issue: {
    kind: "issue",
    projectId: "proj-1",
    tracker: "linear",
    scope: "ENG",
    key: "ENG-42",
  },
  workflow: {
    kind: "workflow",
    runId: "wf-run-1",
    workflow: "release-check",
  },
  device: {
    kind: "device",
    hostId: "local",
    deviceId: "iphone-16",
  },
  observation: {
    kind: "observation",
    subscriptionId: "sub-1",
    eventId: "evt-1",
    sourceId: "src-1",
  },
};

describe("Exodus canonical ResourceRef and deep-link contracts", () => {
  const decodeResourceRef = Schema.decodeUnknownSync(ResourceRef);
  const decodeResourceRefExit = Schema.decodeUnknownExit(ResourceRef);
  const encodeResourceRef = Schema.encodeSync(ResourceRef);
  const decodeRequest = Schema.decodeUnknownExit(MilestoneDeepLinkOpenRequest);
  const decodeResolution = Schema.decodeUnknownSync(ResourceRefResolution);
  const decodeResolutionExit = Schema.decodeUnknownExit(ResourceRefResolution);

  it("round-trips all 20 canonical ResourceRef kinds and optional variants", () => {
    expect(RESOURCE_REF_KINDS).toHaveLength(20);
    expect(new Set(RESOURCE_REF_KINDS).size).toBe(20);

    for (const kind of RESOURCE_REF_KINDS) {
      const sample = canonicalSamples[kind];
      const decoded = decodeResourceRef(sample);
      expect(decoded.kind).toBe(kind);
      expect(encodeResourceRef(decoded)).toEqual(sample);
    }

    expect(
      decodeResourceRef({
        kind: "conversation",
        conversationId: "conv-1",
      }),
    ).toEqual({ kind: "conversation", conversationId: "conv-1" });
    expect(decodeResourceRef({ kind: "automation" })).toEqual({ kind: "automation" });
    expect(
      decodeResourceRef({
        kind: "diff",
        projectId: "proj-1",
        scope: { kind: "working_tree" },
      }),
    ).toEqual({
      kind: "diff",
      projectId: "proj-1",
      scope: { kind: "working_tree" },
    });
    expect(
      decodeResourceRef({
        kind: "observation",
        subscriptionId: "sub-1",
      }),
    ).toEqual({ kind: "observation", subscriptionId: "sub-1" });
  });

  it("rejects legacy thread targets, raw host paths, invalid diff ranges, and excess properties", () => {
    expect(
      Exit.isFailure(
        decodeResourceRefExit({
          kind: "thread",
          threadId: "thread-internal-1",
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeResourceRefExit({
          kind: "conversation",
          conversationId: "conv-1",
          threadId: "thread-leak",
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeResourceRefExit({
          kind: "file",
          projectId: "proj-1",
          path: "/etc/passwd",
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeResourceRefExit({
          kind: "file",
          projectId: "proj-1",
          path: "../secret.txt",
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeResourceRefExit({
          kind: "diff",
          projectId: "proj-1",
          scope: {
            kind: "turn_range",
            conversationId: "conv-1",
            fromTurnCount: 5,
            toTurnCount: 2,
          },
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeResourceRefExit({
          kind: "diff",
          projectId: "proj-1",
          scope: {
            kind: "turn_range",
            conversationId: "conv-1",
            fromTurnCount: 1,
            toTurnCount: 2,
            threadId: "thread-leak",
          },
        }),
      ),
    ).toBe(true);
  });

  it("rejects client-supplied caller and legacy thread targets on MilestoneDeepLinkOpenRequest", () => {
    const validTarget = canonicalSamples.conversation;
    expect(Exit.isSuccess(decodeRequest({ target: validTarget }))).toBe(true);

    expect(
      Exit.isFailure(
        decodeRequest({
          target: validTarget,
          caller: {
            bindingId: "bind-1",
            conversationId: "conv-1",
            botId: "bot-1",
            kind: "bot_main",
            generation: 1,
            projectId: null,
            threadId: "thread-1",
          },
        }),
      ),
    ).toBe(true);

    const requestCodec = Schema.toCodecJson(MilestoneDeepLinkOpenRequest);
    expect(
      Exit.isFailure(
        Schema.decodeUnknownExit(requestCodec)({
          target: validTarget,
          caller: { bindingId: "bind-1" },
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        Schema.encodeUnknownExit(requestCodec)({
          target: validTarget,
          caller: { bindingId: "bind-1" },
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeRequest({
          target: { kind: "thread", threadId: "thread-1" },
        }),
      ),
    ).toBe(true);
  });

  it("decodes allowed routes without threadId and distinguishes explicit denial reasons", () => {
    expect(
      decodeResolution({
        status: "allowed",
        route: {
          resource: { kind: "conversation", conversationId: "conv-1" },
          conversationId: "conv-1",
          botId: "bot-1",
          projectId: null,
        },
      }),
    ).toEqual({
      status: "allowed",
      route: {
        resource: { kind: "conversation", conversationId: "conv-1" },
        conversationId: "conv-1",
        botId: "bot-1",
        projectId: null,
      },
    });

    expect(
      Exit.isFailure(
        decodeResolutionExit({
          status: "allowed",
          route: {
            resource: { kind: "conversation", conversationId: "conv-1" },
            threadId: "thread-leak",
          },
        }),
      ),
    ).toBe(true);

    for (const reason of [
      "source_scope_denied",
      "room_membership_denied",
      "project_grant_revoked",
      "bot_not_active",
      "not_found",
      "unsupported_resource_kind",
    ] as const) {
      expect(decodeResolution({ status: "denied", reason })).toEqual({
        status: "denied",
        reason,
      });
    }
  });
});
