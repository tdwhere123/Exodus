import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  ProjectId,
  BindingId,
  BotId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import {
  CompactionId,
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentRestartCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import {
  createExodusDispatchCommand,
} from "../../../src/protocol/command/command.ts";
import { makeSegmentConfirmRestartSummaryEnvelope, makeSegmentOpenNewEnvelope, makeSegmentRestartEnvelope, makeSegmentRestoreEnvelope, makeSegmentSwitchProjectEnvelope } from "../../../src/conversation/segment/envelopes.ts";


const BOT_ID = BotId.make("bot-1");
const BIND_1 = BindingId.make("bind-1");
const BIND_2 = BindingId.make("bind-2");
const PROJ_1 = ProjectId.make("proj-1");

describe("Exodus client-runtime segments", () => {
  it("builds segment lifecycle command envelopes cleanly", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates segment dispatch metadata"),
        ),
      ),
    );
    const switchEnv = makeSegmentSwitchProjectEnvelope({
      requestId: "req-switch",
      botId: BOT_ID,
      projectId: PROJ_1,
      createNew: true,
    });
    expect(dispatch.requiredScopes(switchEnv)).toEqual([AuthOrchestrationOperateScope]);
    expect(switchEnv.command).toBe(SegmentSwitchProjectCommand);
    expect(switchEnv.payload).toEqual({ botId: BOT_ID, projectId: PROJ_1, createNew: true });

    const openEnv = makeSegmentOpenNewEnvelope({
      requestId: "req-open",
      botId: BOT_ID,
      projectId: null,
    });
    expect(openEnv.command).toBe(SegmentOpenNewCommand);

    const restoreEnv = makeSegmentRestoreEnvelope({
      requestId: "req-restore",
      botId: BOT_ID,
      bindingId: BIND_1,
    });
    expect(restoreEnv.command).toBe(SegmentRestoreCommand);

    const restartEnv = makeSegmentRestartEnvelope({
      requestId: "req-restart",
      botId: BOT_ID,
      mode: "with_summary",
    });
    expect(restartEnv.command).toBe(SegmentRestartCommand);

    const confirmEnv = makeSegmentConfirmRestartSummaryEnvelope({
      requestId: "req-confirm",
      botId: BOT_ID,
      sourceBindingId: BIND_2,
      compactionId: CompactionId.make("compact-1"),
      includeRecentHistory: false,
      expectedVersion: EntityVersion.make(2),
    });
    expect(confirmEnv.command).toBe(SegmentConfirmRestartSummaryCommand);
    expect(confirmEnv.expectedVersion).toBe(2);
  });

});
