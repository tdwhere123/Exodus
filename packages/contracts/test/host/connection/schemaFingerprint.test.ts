import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { rpcSchemaEntries } from "../../../src/protocol/rpcManifest.ts";
import { WsRpcGroup, ServerSelfUpdateRpcGroup } from "../../../src/protocol/rpc/rpc.ts";
import { ExecutionEnvironmentDescriptor } from "../../../src/host/connection/environment.ts";
import { ExecutionDomainEventJson } from "../../../src/execution/events/domainEvents.ts";
import { ExecutionShellStreamItem } from "../../../src/execution/projection/threadProjection.ts";
import { DomainProjectionStreamItem } from "../../../src/protocol/projection/projection.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_HEADER,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  computeSchemaFingerprint,
} from "../../../src/host/index.ts";

describe("schemaFingerprint", () => {
  it("binds every registered RPC and the four wire roots independent of registry order", () => {
    const roots = [
      ["ExecutionEnvironmentDescriptor", ExecutionEnvironmentDescriptor],
      ["DomainProjectionStreamItem", DomainProjectionStreamItem],
      ["ExecutionDomainEventJson", ExecutionDomainEventJson],
      ["ExecutionShellStreamItem", ExecutionShellStreamItem],
    ] as const;
    expect(computeSchemaFingerprint(roots)).not.toBe(ORCHESTRATION_SCHEMA_FINGERPRINT);
    expect(
      computeSchemaFingerprint([
        ...rpcSchemaEntries("server-self-update", ServerSelfUpdateRpcGroup.requests.values()),
        ...rpcSchemaEntries("orchestration", [...WsRpcGroup.requests.values()].reverse()),
        ...roots,
      ]),
    ).toBe(ORCHESTRATION_SCHEMA_FINGERPRINT);
  });

  it("distinguishes method, payload, success and error changes including streamed failures", () => {
    const fingerprint = (...methods: Rpc.AnyWithProps[]) =>
      computeSchemaFingerprint(rpcSchemaEntries("test", methods));
    for (const stream of [true, false] as const) {
      const options = {
        payload: Schema.Struct({ id: Schema.String }),
        success: Schema.String,
        error: Schema.Number,
        stream,
      };
      const rpc = Rpc.make("read", options);
      const base = fingerprint(rpc);
      expect(fingerprint(rpc, Rpc.make("added"))).not.toBe(base);
      expect(fingerprint(Rpc.make("renamed", options))).not.toBe(base);
      expect(fingerprint(Rpc.make("read", { ...options, stream: !stream }))).not.toBe(base);
      expect(fingerprint(rpc.setPayload({ id: Schema.Number }))).not.toBe(base);
      expect(
        fingerprint(rpc.setPayload({ id: Schema.String.check(Schema.isMaxLength(8)) })),
      ).not.toBe(base);
      expect(fingerprint(Rpc.make("read", { ...options, error: Schema.Int }))).not.toBe(base);
      expect(fingerprint(Rpc.make("read", { ...options, success: Schema.Boolean }))).not.toBe(base);
      expect(fingerprint(Rpc.make("read", { ...options, error: Schema.String }))).not.toBe(base);
    }
  });

  it("produces a deterministic prefixed 64-bit hex fingerprint for orchestration schemas", () => {
    expect(ORCHESTRATION_SCHEMA_FINGERPRINT).toMatch(/^sf1:[0-9a-f]{16}$/);
    expect(SCHEMA_FINGERPRINT_QUERY_PARAM).toBe("schemaFingerprint");
    expect(SCHEMA_FINGERPRINT_HEADER).toBe("x-t3-schema-fingerprint");
  });

  it("is deterministic across identical schemas and insensitive to object property declaration order", () => {
    const schemaA = Schema.Struct({
      alpha: Schema.String,
      beta: Schema.Int,
      gamma: Schema.optionalKey(Schema.Boolean),
    });
    const schemaB = Schema.Struct({
      gamma: Schema.optionalKey(Schema.Boolean),
      beta: Schema.Int,
      alpha: Schema.String,
    });

    expect(computeSchemaFingerprint([["Test", schemaA]])).toBe(
      computeSchemaFingerprint([["Test", schemaB]]),
    );
  });

  it("changes when a field is added, removed, renamed, optionality changes, or union member changes", () => {
    const base = Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(["a", "b"]),
      count: Schema.Int,
    });
    const addedField = Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(["a", "b"]),
      count: Schema.Int,
      extra: Schema.Boolean,
    });
    const optionalityChanged = Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(["a", "b"]),
      count: Schema.optionalKey(Schema.Int),
    });
    const unionChanged = Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(["a", "b", "c"]),
      count: Schema.Int,
    });
    const typeChanged = Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(["a", "b"]),
      count: Schema.String,
    });

    const baseFp = computeSchemaFingerprint([["Payload", base]]);
    expect(computeSchemaFingerprint([["Payload", addedField]])).not.toBe(baseFp);
    expect(computeSchemaFingerprint([["Payload", optionalityChanged]])).not.toBe(baseFp);
    expect(computeSchemaFingerprint([["Payload", unionChanged]])).not.toBe(baseFp);
    expect(computeSchemaFingerprint([["Payload", typeChanged]])).not.toBe(baseFp);
  });

  it("handles recursive suspended schemas without infinite recursion", () => {
    interface TreeNode {
      readonly value: string;
      readonly children: ReadonlyArray<TreeNode>;
    }
    const TreeNodeSchema: Schema.Codec<TreeNode> = Schema.Struct({
      value: Schema.String,
      children: Schema.Array(Schema.suspend(() => TreeNodeSchema)),
    });

    const fp1 = computeSchemaFingerprint([["Tree", TreeNodeSchema]]);
    const fp2 = computeSchemaFingerprint([["Tree", TreeNodeSchema]]);
    expect(fp1).toMatch(/^sf1:[0-9a-f]{16}$/);
    expect(fp1).toBe(fp2);
  });

  it("orders enum names and property keys by code point, independent of locale collation", () => {
    const Collation = Schema.Enum({
      Zulu: "Z",
      alpha: "a",
      Beta: "B",
      _under: "_",
      ä: "umlaut",
      Ａ: "fullwidth",
    });
    const schema = Schema.Struct({
      Zulu: Schema.String,
      alpha: Collation,
      Beta: Schema.Int,
      _under: Schema.optionalKey(Schema.Boolean),
      ä: Schema.String,
      Ａ: Schema.String,
    });
    const baseline = computeSchemaFingerprint([["Locale", schema]]);
    const reordered = Schema.Struct({
      Ａ: Schema.String,
      ä: Schema.String,
      _under: Schema.optionalKey(Schema.Boolean),
      Beta: Schema.Int,
      alpha: Collation,
      Zulu: Schema.String,
    });
    expect(computeSchemaFingerprint([["Locale", reordered]])).toBe(baseline);

    // A locale-sensitive collation would change the canonical order; code point order must not.
    const collation = vi.spyOn(String.prototype, "localeCompare").mockImplementation(() => {
      throw new Error("Fingerprint ordering must be locale independent");
    });
    try {
      expect(computeSchemaFingerprint([["Locale", schema]])).toBe(baseline);
      expect(computeSchemaFingerprint([["Locale", reordered]])).toBe(baseline);
    } finally {
      collation.mockRestore();
    }
  });
});
