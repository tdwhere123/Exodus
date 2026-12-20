import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

const buildStrictObjectsAst = (
  baseAst: SchemaAST.Objects,
  checks: SchemaAST.Checks | undefined,
  noExcessProperties: SchemaAST.Check<Record<string, unknown>>,
) =>
  new SchemaAST.Objects(
    baseAst.propertySignatures,
    baseAst.indexSignatures,
    { ...baseAst.annotations, parseOptions: { onExcessProperty: "error" } },
    checks,
    baseAst.encoding,
    baseAst.context,
    [noExcessProperties],
  );

export const strictStruct = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
): Schema.Struct<Fields> => {
  const base = Schema.Struct(fields);
  const allowedKeys = new Set(Object.keys(fields));
  const noExcessProperties = Schema.makeFilter<Record<string, unknown>>(
    (input) => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return true;
      }
      const unexpected = Object.keys(input).filter((key) => !allowedKeys.has(key));
      if (unexpected.length === 0) return true;
      return unexpected.map((key) => ({
        path: [key],
        issue: `Unexpected excess property "${key}"`,
      }));
    },
    { expected: "object without excess properties" },
  );
  const ast = buildStrictObjectsAst(
    base.ast,
    base.ast.checks === undefined ? [noExcessProperties] : [...base.ast.checks, noExcessProperties],
    noExcessProperties,
  );
  const mapFields: Schema.Struct<Fields>["mapFields"] = ((f, options) => {
    const mapped = f(fields);
    const next = strictStruct(mapped);
    if (!options?.unsafePreserveChecks || base.ast.checks === undefined) {
      return next;
    }
    const nextNoExcess = next.ast.encodingChecks?.[0] ?? noExcessProperties;
    return Schema.make(
      buildStrictObjectsAst(next.ast, [...base.ast.checks, nextNoExcess], nextNoExcess),
      { fields: mapped, mapFields: next.mapFields },
    );
  }) as Schema.Struct<Fields>["mapFields"];
  return Schema.make<Schema.Struct<Fields>>(ast, { fields, mapFields });
};
