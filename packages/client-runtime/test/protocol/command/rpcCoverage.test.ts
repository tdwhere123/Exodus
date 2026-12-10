import {
  EXODUS_COMMAND_BINDING_MATRIX,
  EXODUS_RPC_BINDING_MATRIX,
  type CommandBindingEntry,
  type RpcBindingEntry,
} from "@exodus/client-runtime/protocol/command";
import * as Access from "@exodus/client-runtime/access";
import * as Automation from "@exodus/client-runtime/automation";
import * as Bot from "@exodus/client-runtime/bot";
import * as Conversation from "@exodus/client-runtime/conversation";
import * as Timeline from "@exodus/client-runtime/conversation/timeline";
import * as Host from "@exodus/client-runtime/host";
import * as Work from "@exodus/client-runtime/work";
import * as Content from "@exodus/client-runtime/content";
import * as Observation from "@exodus/client-runtime/observation";
import * as Command from "@exodus/client-runtime/protocol/command";
import * as Projection from "@exodus/client-runtime/protocol/projection";
import * as ResourceRef from "@exodus/client-runtime/protocol/resource-ref";
import { ExodusCommandTags } from "@exodus/contracts/protocol/command";
import { ExodusRpcGroup } from "@exodus/contracts/protocol/rpc";
import { expect, it } from "vite-plus/test";

const domainEntrypoints = [
  Access,
  Automation,
  Bot,
  Conversation,
  Timeline,
  Host,
  Work,
  Content,
  Observation,
  Command,
  Projection,
  ResourceRef,
] as const;

const EXPLICIT_CLIENT_RUNTIME_BINDINGS = {
  createExodusEvidenceQueryCommand: Command.createExodusEvidenceQueryCommand,
  createExodusRichContentListCommand: Command.createExodusRichContentListCommand,
  createExodusRichContentReplayCommand: Command.createExodusRichContentReplayCommand,
  createExodusRichContentListSavedCommand: Command.createExodusRichContentListSavedCommand,
  createExodusRichContentSaveCommand: Command.createExodusRichContentSaveCommand,
  createExodusRichContentReuseCommand: Command.createExodusRichContentReuseCommand,
  createExodusObservationSnapshotCommand: Command.createExodusObservationSnapshotCommand,
  createExodusObservationSummaryCommand: Command.createExodusObservationSummaryCommand,
  createExodusObservationHistoryCommand: Command.createExodusObservationHistoryCommand,
  createExodusUsageQueryCommand: Command.createExodusUsageQueryCommand,
  createExodusArchiveImpactQueryCommand: Command.createExodusArchiveImpactQueryCommand,
  createExodusDeletionJobQueryCommand: Command.createExodusDeletionJobQueryCommand,
  createExodusPhysicalResourceSnapshotCommand: Command.createExodusPhysicalResourceSnapshotCommand,
  createExodusObservationSubscriptionGetCommand:
    Command.createExodusObservationSubscriptionGetCommand,
  createExodusObservationSubscriptionListCommand:
    Command.createExodusObservationSubscriptionListCommand,
  createExodusAutomationRuleGetCommand: Command.createExodusAutomationRuleGetCommand,
  createExodusAutomationRuleListCommand: Command.createExodusAutomationRuleListCommand,
  makeSetAutomationRulePausedEnvelope: Automation.makeSetAutomationRulePausedEnvelope,
  makeSetForkRemoteFocusEnvelope: Work.makeSetForkRemoteFocusEnvelope,
  makeDecideHostGrantEnvelope: Work.makeDecideHostGrantEnvelope,
} as const;

type ExplicitBindingName = keyof typeof EXPLICIT_CLIENT_RUNTIME_BINDINGS;

function isExplicitBinding(name: string): name is ExplicitBindingName {
  return Object.hasOwn(EXPLICIT_CLIENT_RUNTIME_BINDINGS, name);
}

function resolveDomainBinding(name: string): unknown {
  if (isExplicitBinding(name)) {
    return EXPLICIT_CLIENT_RUNTIME_BINDINGS[name];
  }
  for (const entrypoint of domainEntrypoints) {
    const value = Reflect.get(entrypoint, name);
    if (value !== undefined) return value;
  }
  return undefined;
}

it("accounts for every Exodus RPC and command with an exported binding or a server-only reason", () => {
  expect(new Set(Object.keys(EXODUS_RPC_BINDING_MATRIX))).toEqual(
    new Set(ExodusRpcGroup.requests.keys()),
  );
  expect(new Set(Object.keys(EXODUS_COMMAND_BINDING_MATRIX))).toEqual(new Set(ExodusCommandTags));

  const bindings: ReadonlyArray<RpcBindingEntry | CommandBindingEntry> = [
    ...Object.values(EXODUS_RPC_BINDING_MATRIX),
    ...Object.values(EXODUS_COMMAND_BINDING_MATRIX),
  ];
  for (const entry of bindings) {
    if (entry.kind === "server_only") {
      expect(entry.reason.trim()).not.toBe("");
    } else {
      expect(resolveDomainBinding(entry.binding), entry.binding).toBeTypeOf("function");
    }
  }
});
