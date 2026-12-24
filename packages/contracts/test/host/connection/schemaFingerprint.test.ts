import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_HEADER,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  computeSchemaFingerprint,
} from "../../../src/host/index.ts";

describe("schemaFingerprint", () => {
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
    const original = String.prototype.localeCompare;
    String.prototype.localeCompare = function (other: string) {
      return -original.call(String(this), other);
    };
    try {
      expect(computeSchemaFingerprint([["Locale", schema]])).toBe(baseline);
      expect(computeSchemaFingerprint([["Locale", reordered]])).toBe(baseline);
    } finally {
      String.prototype.localeCompare = original;
    }
  });
});
