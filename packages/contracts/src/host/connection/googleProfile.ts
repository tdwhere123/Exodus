import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";

export const GoogleProfile = Schema.Struct({
  configured: Schema.Boolean,
  signedIn: Schema.Boolean,
  email: Schema.optionalKey(Schema.String),
  displayName: Schema.optionalKey(Schema.String),
  photoUrl: Schema.optionalKey(Schema.String),
  clientIdConfigured: Schema.Boolean,
});
export type GoogleProfile = typeof GoogleProfile.Type;

export const GoogleSignInInput = Schema.Struct({
  clientId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type GoogleSignInInput = typeof GoogleSignInInput.Type;

export const GoogleSignInResult = Schema.Struct({
  authUrl: Schema.String,
  sessionId: Schema.String,
  redirectUri: Schema.String,
});
export type GoogleSignInResult = typeof GoogleSignInResult.Type;

export const GoogleSignOutResult = Schema.Struct({ signedIn: Schema.Literal(false) });
export type GoogleSignOutResult = typeof GoogleSignOutResult.Type;

export class GoogleProfileAuthError extends Schema.TaggedError<
  GoogleProfileAuthError,
  { readonly brand: unique symbol }
>()("GoogleProfileAuthError", {
  reason: Schema.Literals(["unconfigured", "listener", "storage"]),
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}
