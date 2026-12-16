import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";

export const GoogleProfile = Schema.Struct({
  localSubjectId: Schema.optionalKey(Schema.NonEmptyString),
  linkState: Schema.optionalKey(Schema.Literals(["unlinked", "profile_only", "linked"])),
  configured: Schema.Boolean,
  signedIn: Schema.Boolean,
  email: Schema.optionalKey(Schema.String),
  displayName: Schema.optionalKey(Schema.String),
  photoUrl: Schema.optionalKey(Schema.String),
  clientIdConfigured: Schema.Boolean,
  // Transient and correlated to the attempt, never a callback URL, code or provider payload.
  signInFailure: Schema.optionalKey(
    Schema.Struct({
      sessionId: Schema.String,
      reason: Schema.Literals(["declined", "exchange", "storage", "timeout"]),
    }),
  ),
});
export type GoogleProfile = typeof GoogleProfile.Type;

export const GoogleSignInInput = Schema.Struct({
  clientId: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(256),
      Schema.isPattern(/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/),
    ),
  ),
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
