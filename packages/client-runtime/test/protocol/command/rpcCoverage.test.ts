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

function resolveDomainBinding(name: string): unknown {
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
  expect(new Set(Object.keys(EXODUS_COMMAND_BINDING_MATRIX))).toEqual(
    new Set(ExodusCommandTags),
  );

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
