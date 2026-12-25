import type * as Schema from "effect/Schema";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcSchema from "effect/rpc/RpcSchema";
import { ServerSelfUpdateRpcGroup, WsRpcGroup } from "./rpc/rpc.ts";

type RpcContract = Pick<
  Rpc.AnyWithProps,
  "_tag" | "payloadSchema" | "successSchema" | "errorSchema" | "defectSchema"
> & { readonly middlewares: ReadonlySet<{ readonly error: Schema.Top }> };

// Effect wraps streaming success and error inside the success schema. Include both
// wire channels and middleware failures, even when the immediate RPC error is Never.
export function rpcSchemaEntries(channel: string, requests: Iterable<RpcContract>) {
  const entries: Array<readonly [string, Schema.Top]> = [];
  for (const rpc of requests) {
    const name = JSON.stringify([channel, rpc._tag]);
    entries.push([`${name}.payload`, rpc.payloadSchema], [`${name}.error`, rpc.errorSchema]);
    entries.push([`${name}.defect`, rpc.defectSchema]);
    if (RpcSchema.isStreamSchema(rpc.successSchema)) {
      entries.push(
        [`${name}.stream.success`, rpc.successSchema.success],
        [`${name}.stream.error`, rpc.successSchema.error],
      );
    } else {
      entries.push([`${name}.success`, rpc.successSchema]);
    }
    for (const middleware of rpc.middlewares) {
      entries.push([`${name}.middleware.error`, middleware.error]);
    }
  }
  return entries;
}

// The recovery channel has its own handshake, even when orchestration is incompatible.
export const RPC_SCHEMA_MANIFEST = [
  ...rpcSchemaEntries("orchestration", WsRpcGroup.requests.values()),
  ...rpcSchemaEntries("server-self-update", ServerSelfUpdateRpcGroup.requests.values()),
];
