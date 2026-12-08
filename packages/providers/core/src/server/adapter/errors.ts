import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

export class ProviderDriverError extends Schema.TaggedError<ProviderDriverError>()(
  "ProviderDriverError",
  {
    driver: ProviderDriverKind,
    instanceId: ProviderInstanceId,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Provider driver '${this.driver}' failed to create instance '${this.instanceId}': ${this.detail}`;
  }
}

export class ProviderCredentialError extends Schema.TaggedError<ProviderCredentialError>()(
  "ProviderCredentialError",
  {
    operation: Schema.Literals(["get", "set", "remove"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} stored provider credentials.`;
  }
}

export const PI_NATIVE_WINDOWS_UNAVAILABLE_MESSAGE =
  "Protected Pi conversations cannot start on the native Windows backend in this build. Use a Linux x64 Exodus environment (WSL2 if available) and try again.";

export class ProviderAdapterOpenSessionError extends Schema.TaggedError<ProviderAdapterOpenSessionError>()(
  "ProviderAdapterOpenSessionError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    requiresSignIn: Schema.optional(Schema.Literal(true)),
    unavailableReason: Schema.optional(Schema.Literal("pi_native_windows")),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.driver === "pi" && this.unavailableReason === "pi_native_windows"
      ? PI_NATIVE_WINDOWS_UNAVAILABLE_MESSAGE
      : `Failed to open ${this.driver} provider session ${this.providerSessionId}.`;
  }
}
