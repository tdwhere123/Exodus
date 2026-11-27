import * as Exodus from "@exodus/client-runtime/exodus";
import { ExodusCommandTags } from "@exodus/contracts/protocol/command";
import { ExodusRpcGroup } from "@exodus/contracts/protocol/rpc";
import { expect, it } from "vite-plus/test";

it("accounts for every Exodus RPC and command with an exported binding or a server-only reason", () => {
  expect(new Set(Object.keys(Exodus.EXODUS_RPC_BINDING_MATRIX))).toEqual(
    new Set(ExodusRpcGroup.requests.keys()),
  );
  expect(new Set(Object.keys(Exodus.EXODUS_COMMAND_BINDING_MATRIX))).toEqual(
    new Set(ExodusCommandTags),
  );

  const bindings: ReadonlyArray<Exodus.RpcBindingEntry | Exodus.CommandBindingEntry> = [
    ...Object.values(Exodus.EXODUS_RPC_BINDING_MATRIX),
    ...Object.values(Exodus.EXODUS_COMMAND_BINDING_MATRIX),
  ];
  for (const entry of bindings) {
    if (entry.kind === "server_only") {
      expect(entry.reason.trim()).not.toBe("");
    } else {
      expect(Reflect.get(Exodus, entry.binding), entry.binding).toBeTypeOf("function");
    }
  }
});
