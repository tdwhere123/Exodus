import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { ExecutionDomainEventJson } from "../../execution/events/domainEvents.ts";
import { ExecutionShellStreamItem } from "../../execution/projection/threadProjection.ts";
import { DomainProjectionStreamItem } from "../../protocol/projection/projection.ts";
import { ExecutionEnvironmentDescriptor, ORCHESTRATION_PROTOCOL_VERSION } from "./environment.ts";

export const SCHEMA_FINGERPRINT_QUERY_PARAM = "schemaFingerprint";
export const SCHEMA_FINGERPRINT_HEADER = "x-t3-schema-fingerprint";

const FNV1A_32_OFFSET = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;

function fnv1a32(input: string): string {
  let hash = FNV1A_32_OFFSET;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_32_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

// Locale-independent ordering so the fingerprint is identical on every runtime and locale.
function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function serializePropertyKey(key: PropertyKey): string {
  if (typeof key === "string") return JSON.stringify(key);
  if (typeof key === "number") return `num:${String(key)}`;
  return `sym:${String(key.description ?? "")}`;
}

function serializeLiteral(value: SchemaAST.LiteralValue): string {
  if (typeof value === "string") return `str:${JSON.stringify(value)}`;
  if (typeof value === "bigint") return `bigint:${value.toString()}`;
  return `${typeof value}:${String(value)}`;
}

function canonicalizeAst(ast: SchemaAST.AST, seen: Map<SchemaAST.AST, number>): string {
  const existingId = seen.get(ast);
  if (existingId !== undefined) {
    return `$ref(${existingId})`;
  }

  switch (ast._tag) {
    case "Literal":
      return `Literal(${serializeLiteral(ast.literal)})`;
    case "UniqueSymbol":
      return `UniqueSymbol(${String(ast.symbol.description ?? "")})`;
    case "Enum": {
      const entries = [...ast.enums]
        .sort(([left], [right]) => compareCodePoints(left, right))
        .map(([key, value]) => `${JSON.stringify(key)}=${typeof value}:${String(value)}`);
      return `Enum(${entries.join(",")})`;
    }
    case "TemplateLiteral": {
      const parts = ast.parts.map((part) => canonicalizeAst(part, seen));
      return `TemplateLiteral(${parts.join("+")})`;
    }
    case "Arrays": {
      const elements = ast.elements.map(
        (element) => `${SchemaAST.isOptional(element) ? "?" : ""}${canonicalizeAst(element, seen)}`,
      );
      const rest = ast.rest.map((item) => canonicalizeAst(item, seen));
      return `Arrays([${elements.join(",")}];rest=[${rest.join(",")}])`;
    }
    case "Objects": {
      const props = [...ast.propertySignatures]
        .map((prop) => ({
          key: serializePropertyKey(prop.name),
          optional: SchemaAST.isOptional(prop.type),
          type: canonicalizeAst(prop.type, seen),
        }))
        .sort((left, right) => compareCodePoints(left.key, right.key))
        .map((prop) => `${prop.key}${prop.optional ? "?" : ""}:${prop.type}`);
      const indexSigs = [...ast.indexSignatures]
        .map(
          (sig) => `[${canonicalizeAst(sig.parameter, seen)}]:${canonicalizeAst(sig.type, seen)}`,
        )
        .sort();
      return `Objects({${props.join(",")}};idx=[${indexSigs.join(",")}])`;
    }
    case "Union": {
      const members = ast.types.map((member) => canonicalizeAst(member, seen)).sort();
      return `Union([${members.join("|")}])`;
    }
    case "Suspend": {
      const id = seen.size + 1;
      seen.set(ast, id);
      const inner = canonicalizeAst(ast.thunk(), seen);
      return `Suspend#${id}(${inner})`;
    }
    case "Declaration": {
      const identifier =
        typeof ast.annotations?.identifier === "string" ? ast.annotations.identifier : "";
      const params = ast.typeParameters.map((param) => canonicalizeAst(param, seen));
      return `Declaration(${identifier};[${params.join(",")}])`;
    }
    case "Null":
    case "Undefined":
    case "Void":
    case "Never":
    case "Unknown":
    case "Any":
    case "String":
    case "Number":
    case "Boolean":
    case "BigInt":
    case "Symbol":
    case "ObjectKeyword":
      return ast._tag;
  }
}

export function computeSchemaFingerprint(
  entries: ReadonlyArray<readonly [name: string, schema: Schema.Top]>,
): string {
  const canonical = entries
    .map(([name, schema]) => {
      const encodedAst = SchemaAST.toEncoded(schema.ast);
      return `${name}=${canonicalizeAst(encodedAst, new Map())}`;
    })
    .join("\n");
  const primary = fnv1a32(`v${ORCHESTRATION_PROTOCOL_VERSION}|a|${canonical}`);
  const secondary = fnv1a32(
    `v${ORCHESTRATION_PROTOCOL_VERSION}|b|${canonical.length}|${canonical}`,
  );
  return `sf1:${primary}${secondary}`;
}

export const ORCHESTRATION_SCHEMA_FINGERPRINT = computeSchemaFingerprint([
  ["ExecutionEnvironmentDescriptor", ExecutionEnvironmentDescriptor],
  ["DomainProjectionStreamItem", DomainProjectionStreamItem],
  ["ExecutionDomainEventJson", ExecutionDomainEventJson],
  ["ExecutionShellStreamItem", ExecutionShellStreamItem],
]);
