import {
  AutomationGrantId,
  RequestId,
  type ProjectId,
  type BotId,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import type { AutomationGrant } from "@exodus/contracts/automation";
import * as Effect from "effect/Effect";

import { AutomationGrants } from "../../../src/automation/grant/automationGrants.ts";

export const grantObservationWorker = Effect.fn("ObservationFixture.grantWorker")(
  function* (input: {
    readonly id: string;
    readonly botId: BotId;
    readonly projectId: ProjectId;
    readonly triggers: AutomationGrant["ceiling"]["triggers"];
    readonly allowOfflineCatchup: boolean;
    readonly summaryTransform?: AutomationGrant["ceiling"]["summaryTransform"];
    readonly sourceSelectors?: AutomationGrant["ceiling"]["sourceSelectors"];
    readonly allowedReportConversationIds?: readonly ConversationId[];
  }) {
    const { id, botId, projectId, triggers, allowOfflineCatchup } = input;
    const grants = yield* AutomationGrants;
    const grantId = AutomationGrantId.make(id);
    const audience = { kind: "bot_private", botId } as const;
    const receipt = yield* grants.dispatchCommand({
      command: "automation.putGrant",
      requestId: RequestId.make(id),
      expectedVersion: null,
      payload: {
        grantId,
        botId,
        projectId,
        ceiling: {
          ...(input.summaryTransform ? { summaryTransform: input.summaryTransform } : {}),
          schemaVersion: 1,
          sourceSelectors: input.sourceSelectors ?? [{ ownerKind: "project", projectId }],
          triggers,
          allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
          allowedToolIds: [],
          runtimeCeiling: { maxRuntimeMode: "approval-required" },
          allowedAudiences: [audience],
          ...(input.allowedReportConversationIds
            ? { allowedReportConversationIds: input.allowedReportConversationIds }
            : {}),
          minIntervalMs: 0,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 10,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 1,
          maxDepth: 0,
          maxFanOut: 10,
          allowWebhook: triggers.includes("webhook"),
          allowOfflineCatchup,
        },
      },
    });
    if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome.error);
    return { grantId, audience };
  },
);
