import * as Schema from "effect/Schema";
import { SettingsSecretValue } from "../../host/settings/settingsSecretValue.ts";
import { TrimmedString } from "../../protocol/identity/baseSchemas.ts";
import { DeviceHostId } from "./device.ts";

export const DeviceEasAccountInput = Schema.Struct({
  /** A saved Expo host whose stored token is checked when no new token is given. */
  hostId: Schema.optional(DeviceHostId),
  accessToken: Schema.optional(SettingsSecretValue),
});
export type DeviceEasAccountInput = typeof DeviceEasAccountInput.Type;

export const DeviceEasAccount = Schema.Struct({
  signedInAs: Schema.String,
  credentialSource: Schema.Literals(["settings", "env", "eas-login"]),
  apps: Schema.Array(Schema.Struct({ id: Schema.String, fullName: Schema.String })),
});
export type DeviceEasAccount = typeof DeviceEasAccount.Type;

export const DeviceSimlockIdentityInput = Schema.Struct({
  /** Without one, the gateway this machine's agent-device points at. */
  gatewayUrl: Schema.optional(TrimmedString),
  /** A saved Simlock host whose stored token is checked when no new token is given. */
  hostId: Schema.optional(DeviceHostId),
  agentToken: Schema.optional(SettingsSecretValue),
});
export type DeviceSimlockIdentityInput = typeof DeviceSimlockIdentityInput.Type;

export const DeviceSimlockIdentity = Schema.Struct({
  gatewayUrl: Schema.String,
  /** The label the gateway gave the token. */
  signedInAs: Schema.String,
  /** `env`: this machine's AGENT_DEVICE_DAEMON_AUTH_TOKEN, used because it targets this gateway. */
  tokenSource: Schema.Literals(["entered", "settings", "env"]),
});
export type DeviceSimlockIdentity = typeof DeviceSimlockIdentity.Type;

export class DeviceSimlockIdentityError extends Schema.TaggedError<DeviceSimlockIdentityError>()(
  "DeviceSimlockIdentityError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** Checking an Expo credential failed; no device host is involved yet. */
export class DeviceEasAccountError extends Schema.TaggedError<DeviceEasAccountError>()(
  "DeviceEasAccountError",
  // No cause: this error reaches the browser, and the reason already says what Expo answered.
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}
