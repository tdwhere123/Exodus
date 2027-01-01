import * as Schema from "effect/Schema";
import { BotId, Revision } from "../protocol/identity/ids.ts";
import { EnvironmentId } from "../protocol/identity/baseSchemas.ts";
import { strictCommandStruct } from "../protocol/command/primitives.ts";

const path = Schema.String.check(Schema.isBetweenLength(1, 4096));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const scopeId = Schema.String.check(Schema.isUUID());
const label = Schema.Literals(["desktop", "documents", "downloads", "custom"]);
const proposal = strictCommandStruct({ path, label: Schema.optionalKey(label) });
const selected = strictCommandStruct({ path, candidateDigest: digest });

export const PersonalReadFolderListRequest = strictCommandStruct({ botId: BotId });
export const PersonalReadFolderManageRequest = Schema.Union([
  strictCommandStruct({
    action: Schema.Literal("prepare"),
    botId: BotId,
    paths: Schema.Array(proposal).check(Schema.isBetweenLength(1, 16)),
  }),
  strictCommandStruct({
    action: Schema.Literal("confirm"),
    botId: BotId,
    expectedStateDigest: digest,
    selected: Schema.Array(selected).check(Schema.isBetweenLength(1, 16)),
  }),
  strictCommandStruct({
    action: Schema.Literal("revoke"),
    botId: BotId,
    expectedStateDigest: digest,
    scopeId,
  }),
]);
export const PersonalReadFolderRequest = Schema.Union([
  strictCommandStruct({ action: Schema.Literal("list"), botId: BotId }),
  PersonalReadFolderManageRequest,
]);
export type PersonalReadFolderRequest = typeof PersonalReadFolderRequest.Type;

const folder = Schema.Struct({
  scopeId,
  path,
  title: Schema.String,
  status: Schema.Literals(["active", "revoked"]),
  revision: Revision,
});
export const PersonalReadFolderResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("state"),
    environmentId: EnvironmentId,
    stateDigest: digest,
    folders: Schema.Array(folder),
  }),
  Schema.Struct({
    kind: Schema.Literal("prepared"),
    environmentId: EnvironmentId,
    stateDigest: digest,
    candidates: Schema.Array(
      Schema.Struct({
        path,
        title: Schema.String,
        label: Schema.optionalKey(label),
        candidateDigest: digest,
      }),
    ),
    rejected: Schema.Array(
      Schema.Struct({
        label: Schema.optionalKey(label),
        reason: Schema.Literals(["unavailable", "protected", "outside_home", "overlap"]),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("rejected"),
    reason: Schema.Literals(["permission_denied", "conflict", "unavailable", "invalid_selection"]),
  }),
]);
export type PersonalReadFolderResponse = typeof PersonalReadFolderResponse.Type;
