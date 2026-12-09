import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { IsoDateTime } from "../identity/baseSchemas.ts";
import { ReceiptId, RequestId } from "../identity/ids.ts";

export const strictCommandStruct = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
): Schema.Struct<Fields> => {
  const base = Schema.Struct(fields);
  const allowedKeys = new Set(Object.keys(fields));
  const strict = Schema.Record(Schema.String, Schema.Unknown).pipe(
    Schema.decodeTo(
      base,
      SchemaTransformation.transformEffect({
        decode: (input, options) => {
          const extraKey = Object.keys(input).find((key) => !allowedKeys.has(key));
          if (extraKey !== undefined) {
            return Effect.fail(
              new SchemaIssue.Pointer(
                [extraKey],
                new SchemaIssue.UnexpectedKey(base.ast, input[extraKey], options),
              ),
            );
          }
          return Effect.succeed(input as typeof base.Encoded);
        },
        encode: (input) => Effect.succeed(input as Record<string, unknown>),
      }),
    ),
  );
  return Object.assign(strict, { fields: base.fields }) as unknown as Schema.Struct<Fields>;
};

export const InternalFault = Schema.TaggedStruct("internal_fault", {});
export type InternalFault = typeof InternalFault.Type;

interface CommandDefinition<
  Tag extends string = string,
  Precondition extends Schema.Struct.Fields = Schema.Struct.Fields,
  Payload extends Schema.Top = Schema.Top,
  Result extends Schema.Top = Schema.Top,
> {
  readonly command: Tag;
  readonly precondition: Precondition;
  readonly payload: Payload;
  readonly result: Result;
}

interface CommandPolicy {
  readonly requiresHumanPrincipal: boolean;
  readonly businessError: Schema.Top;
}

export function defineCommandDescriptor<
  const Descriptor extends CommandDefinition & Partial<CommandPolicy>,
>(descriptor: Descriptor): Descriptor {
  return descriptor;
}

export function completeCommandDescriptors<
  const Definitions extends Readonly<Record<string, CommandDefinition>>,
  const Policies extends { readonly [K in keyof Definitions]: CommandPolicy },
>(
  definitions: Definitions,
  policies: Policies,
): {
  readonly [K in keyof Definitions]: Definitions[K] & Policies[K];
} {
  return Object.fromEntries(
    Object.entries(definitions).map(([tag, definition]) => [
      tag,
      defineCommandDescriptor({ ...definition, ...policies[tag as keyof Definitions] }),
    ]),
  ) as { readonly [K in keyof Definitions]: Definitions[K] & Policies[K] };
}

type CommandEnvelopeFields<
  Tag extends string,
  Precondition extends Schema.Struct.Fields,
  Payload extends Schema.Top,
> = {
  readonly requestId: typeof RequestId;
  readonly command: Schema.Literal<Tag>;
  readonly payload: Payload;
} & Precondition;

export function makeCommandEnvelopeSchema<
  const Tag extends string,
  const Precondition extends Schema.Struct.Fields,
  const Payload extends Schema.Top,
>(
  descriptor: CommandDefinition<Tag, Precondition, Payload>,
): Schema.Struct<CommandEnvelopeFields<Tag, Precondition, Payload>> {
  return strictCommandStruct({
    requestId: RequestId,
    command: Schema.Literal(descriptor.command),
    ...descriptor.precondition,
    payload: descriptor.payload,
  }) as unknown as Schema.Struct<CommandEnvelopeFields<Tag, Precondition, Payload>>;
}

function makeCommandOutcomeSchema<const Result extends Schema.Top, const Err extends Schema.Top>(
  result: Result,
  errorSchema: Err,
) {
  return Schema.Union([
    Schema.Struct({ kind: Schema.Literal("success"), value: result }),
    Schema.Struct({ kind: Schema.Literal("error"), error: errorSchema }),
  ]);
}

export function makeCommandReceiptSchema<
  const Tag extends string,
  const Result extends Schema.Top,
  const Err extends Schema.Top,
>(
  descriptor: CommandDefinition<Tag, Schema.Struct.Fields, Schema.Top, Result> & {
    readonly businessError: Err;
  },
) {
  return Schema.Struct({
    requestId: RequestId,
    receiptId: ReceiptId,
    command: Schema.Literal(descriptor.command),
    outcome: makeCommandOutcomeSchema(descriptor.result, descriptor.businessError),
    createdAt: IsoDateTime,
  });
}
