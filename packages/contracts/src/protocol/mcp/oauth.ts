import * as Schema from "effect/Schema";

const issuer = Schema.String.check(
  Schema.isBetweenLength(1, 2048),
  Schema.makeFilter((value) => {
    const url = URL.parse(value);
    return (
      !!url &&
      url.protocol === "https:" &&
      !url.search &&
      !url.hash &&
      !url.password &&
      !url.username
    );
  }),
);
export const ExternalMcpOAuthConfig = Schema.Struct({
  issuer,
  clientId: Schema.String.check(Schema.isBetweenLength(1, 512), Schema.isTrimmed()),
  scope: Schema.optionalKey(
    Schema.String.check(Schema.isBetweenLength(1, 1024), Schema.isTrimmed()),
  ),
});
export type ExternalMcpOAuthConfig = typeof ExternalMcpOAuthConfig.Type;
export const ExternalMcpOAuthConnection = Schema.Struct({
  ...ExternalMcpOAuthConfig.fields,
  connectionId: Schema.String.check(Schema.isUUID()),
});
export type ExternalMcpOAuthConnection = typeof ExternalMcpOAuthConnection.Type;
export const ExternalMcpOAuthRequest = Schema.Struct({
  serverId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/)),
  expectedVersion: Schema.Int.check(Schema.isGreaterThan(0)),
  action: Schema.Literals(["begin", "finish", "revoke"]),
});
export type ExternalMcpOAuthRequest = typeof ExternalMcpOAuthRequest.Type;
export const ExternalMcpOAuthResponse = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("redirect"), authorizationUrl: Schema.String }),
  Schema.Struct({
    kind: Schema.Literals(["pending", "authorized", "revoked", "revoked_local", "rejected"]),
  }),
]);
export type ExternalMcpOAuthResponse = typeof ExternalMcpOAuthResponse.Type;
