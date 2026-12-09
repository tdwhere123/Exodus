import type { ObservationSourceConfigField } from "@exodus/contracts/observation";
import * as SchemaAST from "effect/SchemaAST";

/** Config field metadata for the source catalog. Non-struct schemas become one value field. */
export function describeSourceConfigFields(schema: {
  readonly ast: SchemaAST.AST;
}): ReadonlyArray<ObservationSourceConfigField> {
  const ast = schema.ast;
  if (!SchemaAST.isObjects(ast)) {
    if (ast._tag === "Any" || ast._tag === "Unknown" || ast._tag === "Void") return [];
    return [
      { name: "value", required: !SchemaAST.isOptional(ast), valueKind: ast._tag.slice(0, 32) },
    ];
  }
  return ast.propertySignatures.flatMap((property) => {
    if (
      typeof property.name !== "string" ||
      property.name.length === 0 ||
      property.name.length > 128
    ) {
      return [];
    }
    const description = SchemaAST.resolveDescription(property.type);
    return [
      {
        name: property.name,
        required: !SchemaAST.isOptional(property.type),
        valueKind: property.type._tag.slice(0, 32),
        ...(description === undefined || description.length > 256 ? {} : { description }),
      },
    ];
  });
}
