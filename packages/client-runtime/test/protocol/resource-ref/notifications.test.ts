import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  EnvironmentId,
  ProjectId,
  BotId,
  ConversationId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  SourceId,
  Revision,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { EXODUS_MILESTONE_DEEP_LINK_METHODS } from "@exodus/contracts/protocol/rpc";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "@effect/vitest";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import {
  createResolveResourceRefCommand,
  createResourceRefResolutionInvoker,
  makeMilestoneDeepLinkOpenRequest,
  requiresServerResourceResolution,
  resourceRefIdentityKey,
} from "../../../src/protocol/resource-ref/notifications.ts";

describe("Exodus client-runtime resource notification helpers", () => {
  it("keeps the unfiltered daily files tab distinct from each partner's files", () => {
    const all = { kind: "daily-files" } as const;
    const ada = { ...all, botId: BotId.make("ada") };
    const mira = { ...all, botId: BotId.make("mira") };
    expect(resourceRefIdentityKey(all)).toBe("daily-files");
    expect(resourceRefIdentityKey(ada)).not.toBe(resourceRefIdentityKey(all));
    expect(resourceRefIdentityKey(ada)).not.toBe(resourceRefIdentityKey(mira));
    expect(makeMilestoneDeepLinkOpenRequest(ada)).toEqual({ target: ada });
    expect(requiresServerResourceResolution(ada)).toBe(false);
  });

  it("keeps exact artifacts separate by environment and delivered revision", () => {
    const source = {
      kind: "artifact" as const,
      artifactId: "artifact-1",
      sourceId: SourceId.make("same-source"),
      workItemId: WorkItemId.make("work-1"),
      revision: Revision.make(1),
    };
    const first = { ...source, environmentId: EnvironmentId.make("env-1") };
    const second = { ...source, environmentId: EnvironmentId.make("env-2") };
    expect(resourceRefIdentityKey(first)).not.toBe(resourceRefIdentityKey(second));
    expect(resourceRefIdentityKey(first)).not.toBe(
      resourceRefIdentityKey({ ...first, revision: Revision.make(2) }),
    );
    expect(resourceRefIdentityKey(first)).not.toBe(resourceRefIdentityKey(source));
    expect(makeMilestoneDeepLinkOpenRequest(first)).toEqual({ target: first });
  });

  it("builds strict MilestoneDeepLinkOpenRequest payloads without caller and rejects invalid targets", () => {
    const target: ResourceRef = {
      kind: "conversation",
      conversationId: ConversationId.make("conv-1"),
      presentation: "composer",
    };
    expect(makeMilestoneDeepLinkOpenRequest(target)).toEqual({ target });
    expect(() =>
      makeMilestoneDeepLinkOpenRequest({
        kind: "thread",
        threadId: "thread-leak",
      } as unknown as ResourceRef),
    ).toThrow();
  });

  it("distinguishes server-backed resources from client-local layout kinds and produces stable identity keys", () => {
    const convA: ResourceRef = {
      kind: "conversation",
      conversationId: ConversationId.make("conv-1"),
    };
    const convB: ResourceRef = {
      kind: "conversation",
      conversationId: ConversationId.make("conv-1"),
      presentation: "timeline",
    };
    expect(resourceRefIdentityKey(convA)).toBe(resourceRefIdentityKey(convB));
    expect(requiresServerResourceResolution(convA)).toBe(true);

    expect(requiresServerResourceResolution({ kind: "contacts" })).toBe(false);
    expect(requiresServerResourceResolution({ kind: "attention" })).toBe(false);
    expect(
      requiresServerResourceResolution({
        kind: "background-work",
        filter: { responsibleBotId: BotId.make("bot-1") },
      }),
    ).toBe(false);
    expect(
      requiresServerResourceResolution({
        kind: "background-work",
        filter: { workItemId: WorkItemId.make("wi-1") },
      }),
    ).toBe(true);
    expect(requiresServerResourceResolution({ kind: "automation" })).toBe(false);
    expect(
      requiresServerResourceResolution({
        kind: "automation",
        ruleId: ObservationRuleId.make("rule-1"),
      }),
    ).toBe(true);
    expect(
      requiresServerResourceResolution({
        kind: "observation",
        subscriptionId: ObservationSubscriptionId.make("sub-1"),
        eventId: ObservationEventId.make("evt-1"),
        sourceId: SourceId.make("src-1"),
      }),
    ).toBe(true);
    expect(
      resourceRefIdentityKey({
        kind: "file",
        projectId: ProjectId.make("proj-1"),
        path: "src/app.ts",
        revealLine: 10,
      }),
    ).toBe(
      resourceRefIdentityKey({
        kind: "file",
        projectId: ProjectId.make("proj-1"),
        path: "src/app.ts",
        revealLine: 99,
      }),
    );
  });

  it.effect("invokes exodus.milestoneDeepLink.open with canonical ResourceRef payloads", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly method: string; readonly payload: unknown }> = [];
      const invoker = createResourceRefResolutionInvoker((method, payload) => {
        calls.push({ method, payload });
        return Effect.succeed({
          status: "allowed" as const,
          route: {
            resource: { kind: "bot-profile", botId: BotId.make("bot-1") },
            botId: BotId.make("bot-1"),
          },
        } as never);
      });

      const target: ResourceRef = { kind: "bot-profile", botId: BotId.make("bot-1") };
      const res = yield* invoker.resolveResource(target);
      expect(res.status).toBe("allowed");
      expect(calls).toEqual([
        {
          method: EXODUS_MILESTONE_DEEP_LINK_METHODS.open,
          payload: { target },
        },
      ]);

      const registryLayer = Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        list: Effect.succeed([]),
        get: () => Effect.die("unused"),
        upsert: () => Effect.die("unused"),
        remove: () => Effect.die("unused"),
        changes: Stream.empty,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const runtime = Atom.runtime(registryLayer);
      const command = createResolveResourceRefCommand(runtime);
      expect(command.label).toBe("environment-data:exodus:resource-ref-open");
      expect(command.requiredScopes({ target })).toEqual([AuthOrchestrationReadScope]);
      expect(typeof command.run).toBe("function");
      const atomRegistry = AtomRegistry.make();
      try {
        expect(atomRegistry.get(command.permissionAtom(EnvironmentId.make("env-1")))).toBe(false);
      } finally {
        atomRegistry.dispose();
      }
    }),
  );
});
