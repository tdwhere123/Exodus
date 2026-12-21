import {
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  AuthOrchestrationOperateScope,
  AuthAdministrativeClientScopes,
  AuthStandardClientScopes,
  AuthDefaultPairingScopes,
  pairingPermissions,
  authScopeResponse,
  mcpClientScopes,
  type AuthClientSession,
  type AuthPairingCredentialResult,
} from "@exodus/contracts/access";
import type { AuthSessionId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ServerEnvironment from "../../platform/identity/ServerEnvironmentTag.ts";
import * as EnvironmentAuthPolicy from "./EnvironmentAuthPolicy.ts";
import {
  CLOUD_CONNECT_SUBJECT,
  EnvironmentAuth,
  INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
  ServerAuthAuthenticatedAccessTokenIssueError,
  ServerAuthAuthenticatedSessionIssueError,
  ServerAuthBootstrapCredentialValidationError,
  ServerAuthCloudHealthJwtSigningError,
  ServerAuthCloudLinkJwtSigningError,
  ServerAuthCloudMintJwtSigningError,
  ServerAuthCloudMintPublicKeyMissingError,
  ServerAuthCloudRelayIssuerMissingError,
  ServerAuthConnectApprovalPendingError,
  ServerAuthConnectDevicesError,
  ServerAuthCredentialError,
  ServerAuthDpopReplayKeyCalculationError,
  ServerAuthDpopReplayStateRecordError,
  ServerAuthForbiddenOperationError,
  ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthInvalidRequestError,
  ServerAuthInvalidScopeError,
  ServerAuthLinkedCloudAccountMissingError,
  ServerAuthLinkedCloudAccountReadError,
  ServerAuthLinkedCloudAccountVerificationError,
  ServerAuthMcpApprovalCodeError,
  ServerAuthMissingCredentialError,
  ServerAuthOtherSessionsRevocationError,
  ServerAuthPairingLinkCreationError,
  ServerAuthPairingLinkRevocationError,
  ServerAuthPairingLinksListError,
  ServerAuthScopeNotGrantedError,
  ServerAuthSessionCredentialValidationError,
  ServerAuthSessionRevocationError,
  ServerAuthSessionTokenIssueError,
  ServerAuthSessionsListError,
  ServerAuthWebSocketTokenIssueError,
  isServerAuthCredentialError,
  isServerAuthInternalError,
  isServerAuthInvalidRequestError,
  serverAuthCredentialReason,
  serverAuthDpopFailureReason,
  serverAuthInvalidRequestReason,
  type AuthenticatedSession,
  type IssuedBearerSession,
  type IssuedPairingLink,
  type McpClientSession,
} from "../../protocol/auth/EnvironmentAuthTag.ts";
import * as PairingGrantStore from "./store/PairingGrantStore.ts";
import * as ServerSecretStore from "../secrets/ServerSecretStore.ts";
import * as SessionStore from "./store/SessionStore.ts";
import { REUSABLE_DEV_SESSION_EXPIRES_AT } from "./ReusableDevAuth.ts";
import * as SqlitePersistence from "../../platform/sqlite/Sqlite.ts";
import {
  MCP_APPROVAL_SUBJECT_PREFIX,
  PEER_LINK_PAIRING_SUBJECT_PREFIX,
} from "./store/AuthPairingLinks.ts";
import {
  makeAuthContext,
  mapSessionVerificationErrors,
  parseBearerToken,
  MCP_CLIENT_SUBJECT,
  makeRequestIdentity,
  makeWebSocketAccess,
} from "./authentication/RequestAuthentication.ts";
export {
  parseBearerToken,
  selectRequestCredential,
  isBrowserCookieCredential,
} from "./authentication/RequestAuthentication.ts";
import {
  makeBootstrapGrants,
  makeBrowserSessions,
  makeAccessTokens,
} from "./authentication/BootstrapExchange.ts";

const DEFAULT_SESSION_SUBJECT = "cli-issued-session";

const MCP_CLIENT_SESSION_TTL = Duration.days(30);

// A peer link's session moves back out to its full lifetime when a call finds it this far
// short, so a used link never expires and a busy one writes at most once per step.
const PEER_LINK_RENEWAL_STEP = Duration.days(1);

export {
  CLOUD_CONNECT_SUBJECT,
  EnvironmentAuth,
  INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
  ServerAuthAuthenticatedAccessTokenIssueError,
  ServerAuthAuthenticatedSessionIssueError,
  ServerAuthBootstrapCredentialValidationError,
  ServerAuthCloudHealthJwtSigningError,
  ServerAuthCloudLinkJwtSigningError,
  ServerAuthCloudMintJwtSigningError,
  ServerAuthCloudMintPublicKeyMissingError,
  ServerAuthCloudRelayIssuerMissingError,
  ServerAuthConnectApprovalPendingError,
  ServerAuthConnectDevicesError,
  ServerAuthCredentialError,
  ServerAuthDpopReplayKeyCalculationError,
  ServerAuthDpopReplayStateRecordError,
  ServerAuthForbiddenOperationError,
  ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthInvalidRequestError,
  ServerAuthInvalidScopeError,
  ServerAuthLinkedCloudAccountMissingError,
  ServerAuthLinkedCloudAccountReadError,
  ServerAuthLinkedCloudAccountVerificationError,
  ServerAuthMcpApprovalCodeError,
  ServerAuthMissingCredentialError,
  ServerAuthOtherSessionsRevocationError,
  ServerAuthPairingLinkCreationError,
  ServerAuthPairingLinkRevocationError,
  ServerAuthPairingLinksListError,
  ServerAuthScopeNotGrantedError,
  ServerAuthSessionCredentialValidationError,
  ServerAuthSessionRevocationError,
  ServerAuthSessionTokenIssueError,
  ServerAuthSessionsListError,
  ServerAuthWebSocketTokenIssueError,
  isServerAuthCredentialError,
  isServerAuthInternalError,
  isServerAuthInvalidRequestError,
  serverAuthCredentialReason,
  serverAuthDpopFailureReason,
  serverAuthInvalidRequestReason,
  type AuthenticatedSession,
  type IssuedBearerSession,
  type IssuedPairingLink,
  type McpClientSession,
};

const bySessionPriority = (left: AuthClientSession, right: AuthClientSession) => {
  const leftCanManage = left.scopes.includes(AuthAccessWriteScope);
  const rightCanManage = right.scopes.includes(AuthAccessWriteScope);
  if (leftCanManage !== rightCanManage) {
    return leftCanManage ? -1 : 1;
  }
  if (left.connected !== right.connected) {
    return left.connected ? -1 : 1;
  }
  return right.issuedAt.epochMilliseconds - left.issuedAt.epochMilliseconds;
};

const isMcpClientAccess = Schema.is(AuthMcpClientAccess);

const normalizeVerificationCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, "");

/** The level an approval code's subject names, or undefined for any other code. */
const mcpApprovalLevel = (subject: string): AuthMcpClientAccess | undefined => {
  const level = subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX)
    ? subject.slice(MCP_APPROVAL_SUBJECT_PREFIX.length)
    : undefined;
  return isMcpClientAccess(level) ? level : undefined;
};

const makePairingLinks = ({
  bootstrapCredentials,
}: Effect.Success<ReturnType<typeof makeAuthContext>>) => {
  const toPairingCredential = (issued: IssuedPairingLink): AuthPairingCredentialResult => ({
    permissions: issued.scopes,
    id: issued.id,
    credential: issued.credential,
    ...(issued.label ? { label: issued.label } : {}),
    expiresAt: issued.expiresAt,
  });

  const createPairingLink = Effect.fn("EnvironmentAuth.createPairingLink")(
    function* (input: Parameters<EnvironmentAuth["Service"]["createPairingLink"]>[0]) {
      const createdAt = yield* DateTime.now;
      const issued = yield* bootstrapCredentials.issueOneTimeToken(input);
      return {
        id: issued.id,
        credential: issued.credential,
        scopes: input?.scopes ?? AuthDefaultPairingScopes,
        subject: input?.subject ?? "one-time-token",
        ...(issued.label ? { label: issued.label } : {}),
        createdAt: DateTime.toUtc(createdAt),
        expiresAt: DateTime.toUtc(issued.expiresAt),
      } satisfies IssuedPairingLink;
    },
    Effect.mapError((cause) => new ServerAuthPairingLinkCreationError({ cause })),
  );

  const listPairingLinks: EnvironmentAuth["Service"]["listPairingLinks"] = (input) =>
    bootstrapCredentials.listActive().pipe(
      Effect.map((pairingLinks) => {
        const excludedSubjects = input?.excludeSubjects ?? [
          INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
        ];
        return pairingLinks
          .filter(
            (pairingLink) =>
              !excludedSubjects.includes(pairingLink.subject) &&
              !pairingLink.subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX),
          )
          .map((link) => ({ ...link, ...authScopeResponse(link.scopes) }))
          .toSorted(
            (left, right) => right.createdAt.epochMilliseconds - left.createdAt.epochMilliseconds,
          );
      }),
      Effect.mapError((cause) => new ServerAuthPairingLinksListError({ cause })),
      Effect.withSpan("EnvironmentAuth.listPairingLinks"),
    );

  const revokePairingLink: EnvironmentAuth["Service"]["revokePairingLink"] = (id) =>
    bootstrapCredentials.revoke(id).pipe(
      Effect.mapError((cause) => new ServerAuthPairingLinkRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokePairingLink"),
    );
  return { createPairingLink, toPairingCredential, listPairingLinks, revokePairingLink };
};

const makeConnectDevices = (
  { bootstrapCredentials, sessions }: Effect.Success<ReturnType<typeof makeAuthContext>>,
  { connectTrustLock }: Effect.Success<ReturnType<typeof makeBootstrapGrants>>,
  { createPairingLink }: ReturnType<typeof makePairingLinks>,
) => {
  const issueConnectCredential: EnvironmentAuth["Service"]["issueConnectCredential"] = Effect.fn(
    "EnvironmentAuth.issueConnectCredential",
  )(function* ({ proofKeyThumbprint, requireApproval }) {
    return yield* issueConnectCredentialLocked({ proofKeyThumbprint, requireApproval }).pipe(
      connectTrustLock.withPermits(1),
    );
  });
  // Untraced: the issueConnectCredential span above already covers it.
  const issueConnectCredentialLocked = Effect.fnUntraced(function* ({
    proofKeyThumbprint,
    requireApproval,
  }: Parameters<EnvironmentAuth["Service"]["issueConnectCredential"]>[0]) {
    const mustWait =
      requireApproval &&
      !(yield* bootstrapCredentials
        .isConnectDeviceTrusted(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause }))));
    if (mustWait) {
      const pending = yield* bootstrapCredentials
        .findPendingConnect(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
      if (Option.isSome(pending)) {
        return { credential: pending.value.credential, expiresAt: pending.value.expiresAt };
      }
    }
    const issued = yield* createPairingLink({
      // A device proof confirms possession only. Connect has no privileged scope selector.
      scopes: AuthDefaultPairingScopes,
      subject: CLOUD_CONNECT_SUBJECT,
      // Long enough for someone to notice the request and approve it.
      ttl: mustWait ? Duration.minutes(10) : Duration.minutes(2),
      label: "T3 Connect",
      proofKeyThumbprint,
      ...(mustWait ? { requiresConnectApproval: true } : {}),
    });
    return { credential: issued.credential, expiresAt: issued.expiresAt };
  });

  const approveConnectDevice: EnvironmentAuth["Service"]["approveConnectDevice"] = (
    pairingLinkId,
  ) =>
    bootstrapCredentials.approveConnectRequest(pairingLinkId).pipe(
      Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })),
      Effect.withSpan("EnvironmentAuth.approveConnectDevice"),
    );

  const connectRequestsShowingCode: EnvironmentAuth["Service"]["connectRequestsShowingCode"] =
    Effect.fn("EnvironmentAuth.connectRequestsShowingCode")(function* (verificationCode) {
      const wanted = normalizeVerificationCode(verificationCode);
      const links = yield* bootstrapCredentials
        .listActive()
        .pipe(Effect.mapError((cause) => new ServerAuthPairingLinksListError({ cause })));
      return links.flatMap((link) =>
        link.connectDeviceRequest !== undefined &&
        normalizeVerificationCode(link.connectDeviceRequest.verificationCode) === wanted
          ? [link.id]
          : [],
      );
    });

  const listConnectDevices: EnvironmentAuth["Service"]["listConnectDevices"] = () =>
    bootstrapCredentials.listConnectDevices().pipe(
      Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })),
      Effect.withSpan("EnvironmentAuth.listConnectDevices"),
    );

  const revokeConnectDevice: EnvironmentAuth["Service"]["revokeConnectDevice"] = Effect.fn(
    "EnvironmentAuth.revokeConnectDevice",
  )(function* (proofKeyThumbprint) {
    return yield* Effect.gen(function* () {
      const removed = yield* bootstrapCredentials
        .revokeConnectDevice(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
      const revokedSessions = yield* sessions
        .revokeByProofKey(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
      return removed || revokedSessions > 0;
    }).pipe(connectTrustLock.withPermits(1));
  });

  const connectDevicesShowingCode: EnvironmentAuth["Service"]["connectDevicesShowingCode"] =
    Effect.fn("EnvironmentAuth.connectDevicesShowingCode")(function* (verificationCode) {
      const wanted = normalizeVerificationCode(verificationCode);
      return (yield* listConnectDevices()).filter(
        (device) => normalizeVerificationCode(device.verificationCode) === wanted,
      );
    });
  return {
    revokeConnectDevice,
    issueConnectCredential,
    approveConnectDevice,
    connectRequestsShowingCode,
    listConnectDevices,
    connectDevicesShowingCode,
  };
};

const makeSessionManagement = (
  { sessions, devAuth }: Effect.Success<ReturnType<typeof makeAuthContext>>,
  { createPairingLink, toPairingCredential }: ReturnType<typeof makePairingLinks>,
) => {
  const issueSession: EnvironmentAuth["Service"]["issueSession"] = (input) =>
    sessions
      .issue({
        subject: input?.subject ?? DEFAULT_SESSION_SUBJECT,
        method: "bearer-access-token",
        scopes: input?.scopes ?? AuthStandardClientScopes,
        client: {
          ...(input?.label ? { label: input.label } : {}),
          deviceType: "bot",
        },
        ...(input?.ttl ? { ttl: input.ttl } : {}),
      })
      .pipe(
        Effect.map(
          (issued) =>
            ({
              sessionId: issued.sessionId,
              token: issued.token,
              method: "bearer-access-token",
              scopes: issued.scopes,
              subject: input?.subject ?? DEFAULT_SESSION_SUBJECT,
              client: issued.client,
              expiresAt: DateTime.toUtc(issued.expiresAt),
            }) satisfies IssuedBearerSession,
        ),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
        Effect.withSpan("EnvironmentAuth.issueSession"),
      );

  const listSessions: EnvironmentAuth["Service"]["listSessions"] = () =>
    sessions.listActive().pipe(
      Effect.map((activeSessions) => activeSessions.toSorted(bySessionPriority)),
      Effect.mapError((cause) => new ServerAuthSessionsListError({ cause })),
      Effect.withSpan("EnvironmentAuth.listSessions"),
    );

  const revokeSession: EnvironmentAuth["Service"]["revokeSession"] = (sessionId) =>
    sessions.revoke(sessionId).pipe(
      Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeSession"),
    );

  const revokeOtherSessionsExcept = (sessionId: AuthSessionId) =>
    sessions.revokeAllExcept(sessionId).pipe(
      Effect.mapError((cause) => new ServerAuthOtherSessionsRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeOtherSessionsExcept"),
    );

  const issuePairingCredential: EnvironmentAuth["Service"]["issuePairingCredential"] = (input) =>
    createPairingLink({
      scopes: pairingPermissions(input),
      subject:
        input?.purpose === "peer-link" && input.access
          ? `${PEER_LINK_PAIRING_SUBJECT_PREFIX}${input.access}`
          : "one-time-token",
      ...(input?.label ? { label: input.label } : {}),
      ...(input?.access && input.purpose !== "peer-link" ? { mcpApproval: input.access } : {}),
    }).pipe(
      Effect.map((issued) => ({
        ...toPairingCredential(issued),
        ...(input?.access ? { access: input.access } : {}),
        ...(input?.access && input.purpose === "peer-link" ? { purpose: input.purpose } : {}),
      })),
      Effect.withSpan("EnvironmentAuth.issuePairingCredential"),
    );

  const issueStartupPairingCredential: EnvironmentAuth["Service"]["issueStartupPairingCredential"] =
    () => {
      const fallback = createPairingLink({
        scopes: AuthAdministrativeClientScopes,
        subject: INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
        purpose: "startup",
      }).pipe(Effect.map(toPairingCredential));
      if (!devAuth) {
        return fallback.pipe(Effect.withSpan("EnvironmentAuth.issueStartupPairingCredential"));
      }
      return sessions.verify(devAuth.credential).pipe(
        Effect.map(
          (session) =>
            ({
              id: session.sessionId,
              credential: devAuth.credential,
              label: "Reusable dev token",
              expiresAt: DateTime.toUtc(session.expiresAt ?? REUSABLE_DEV_SESSION_EXPIRES_AT),
            }) satisfies AuthPairingCredentialResult,
        ),
        Effect.catch((cause) =>
          SessionStore.isSessionCredentialInvalidError(cause)
            ? fallback
            : Effect.fail(new ServerAuthPairingLinkCreationError({ cause })),
        ),
        Effect.withSpan("EnvironmentAuth.issueStartupPairingCredential"),
      );
    };
  return {
    listSessions,
    revokeSession,
    revokeOtherSessionsExcept,
    issueStartupPairingCredential,
    issuePairingCredential,
    issueSession,
  };
};

const makeClientSessions = (
  { sessions, bootstrapCredentials }: Effect.Success<ReturnType<typeof makeAuthContext>>,
  { connectTrustLock }: Effect.Success<ReturnType<typeof makeBootstrapGrants>>,
  { revokeConnectDevice }: ReturnType<typeof makeConnectDevices>,
  {
    listSessions,
    revokeSession,
    revokeOtherSessionsExcept,
    issueStartupPairingCredential,
  }: ReturnType<typeof makeSessionManagement>,
) => {
  const listClientSessions: EnvironmentAuth["Service"]["listClientSessions"] = (currentSessionId) =>
    listSessions().pipe(
      Effect.map((clientSessions) =>
        clientSessions.map((clientSession): AuthClientSession => ({
          ...clientSession,
          ...authScopeResponse(clientSession.scopes),
          current: clientSession.sessionId === currentSessionId,
        })),
      ),
      Effect.withSpan("EnvironmentAuth.listClientSessions"),
    );

  const proofKeyOf = (sessionId: AuthSessionId) =>
    sessions
      .proofKeyThumbprintOf(sessionId)
      .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));

  const revokeClient: EnvironmentAuth["Service"]["revokeClient"] = Effect.fn(
    "EnvironmentAuth.revokeClient",
  )(function* (sessionId) {
    // A T3 Connect device would otherwise mint itself a new session right away.
    return yield* Option.match(yield* proofKeyOf(sessionId), {
      onNone: () => revokeSession(sessionId),
      onSome: revokeConnectDevice,
    });
  });

  const revokeClientSession: EnvironmentAuth["Service"]["revokeClientSession"] = Effect.fn(
    "EnvironmentAuth.revokeClientSession",
  )(function* (currentSessionId, targetSessionId) {
    if (currentSessionId === targetSessionId) {
      return yield* new ServerAuthForbiddenOperationError({});
    }
    const targetProofKey = Option.getOrUndefined(yield* proofKeyOf(targetSessionId));
    // Revoking the caller's own device would cut off the caller too.
    if (
      targetProofKey !== undefined &&
      Option.getOrUndefined(yield* proofKeyOf(currentSessionId)) === targetProofKey
    ) {
      return yield* revokeSession(targetSessionId);
    }
    return yield* revokeClient(targetSessionId);
  });

  const revokeOtherClientSessions: EnvironmentAuth["Service"]["revokeOtherClientSessions"] =
    Effect.fn("EnvironmentAuth.revokeOtherClientSessions")(function* (currentSessionId) {
      const currentProofKey = yield* sessions
        .proofKeyThumbprintOf(currentSessionId)
        .pipe(Effect.mapError((cause) => new ServerAuthOtherSessionsRevocationError({ cause })));
      return yield* Effect.gen(function* () {
        yield* bootstrapCredentials
          .revokeConnectDevicesExcept(Option.getOrNull(currentProofKey))
          .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
        return yield* revokeOtherSessionsExcept(currentSessionId);
      }).pipe(connectTrustLock.withPermits(1));
    });

  const issueStartupPairingUrl: EnvironmentAuth["Service"]["issueStartupPairingUrl"] = (baseUrl) =>
    issueStartupPairingCredential().pipe(
      Effect.map((issued) => {
        const url = new URL(baseUrl);
        url.pathname = "/pair";
        url.searchParams.delete("token");
        url.hash = new URLSearchParams([["token", issued.credential]]).toString();
        return url.toString();
      }),
      Effect.withSpan("EnvironmentAuth.issueStartupPairingUrl"),
    );
  return {
    listClientSessions,
    revokeClient,
    revokeClientSession,
    revokeOtherClientSessions,
    issueStartupPairingUrl,
  };
};

const makePeerRenewal = (
  sessions: Effect.Success<ReturnType<typeof makeAuthContext>>["sessions"],
) => {
  /** The expiry of a verified peer link session, moved out when this use finds it a step short. */
  // Renewal runs within the existing MCP authentication operation.
  const renewPeerLinkSession = Effect.fnUntraced(function* (
    sessionId: AuthSessionId,
    expiresAt: DateTime.DateTime,
  ) {
    const now = yield* DateTime.now;
    const renewed = DateTime.add(now, {
      milliseconds: Duration.toMillis(MCP_CLIENT_SESSION_TTL),
    });
    if (DateTime.distance(expiresAt, renewed).pipe(Duration.isLessThan(PEER_LINK_RENEWAL_STEP))) {
      return DateTime.toUtc(expiresAt);
    }
    const current = yield* sessions
      .extend(sessionId, renewed, PEER_LINK_RENEWAL_STEP)
      .pipe(mapSessionVerificationErrors);
    // A revoke can land between the verification and the update.
    if (Option.isNone(current)) {
      return yield* new ServerAuthInvalidCredentialError({
        diagnostic: "The peer link session ended before it could be renewed.",
      });
    }
    return current.value;
  });
  return renewPeerLinkSession;
};

const makeMcpAccess = (
  { sessions }: Effect.Success<ReturnType<typeof makeAuthContext>>,
  { resolveBootstrapGrant }: Effect.Success<ReturnType<typeof makeBootstrapGrants>>,
  { revokeSession }: ReturnType<typeof makeSessionManagement>,
) => {
  const renewPeerLinkSession = makePeerRenewal(sessions);

  const authenticateMcpClient: EnvironmentAuth["Service"]["authenticateMcpClient"] = (request) => {
    const token = parseBearerToken(request);
    if (token === null) return Effect.fail(new ServerAuthMissingCredentialError({}));
    return sessions.verify(token).pipe(
      mapSessionVerificationErrors,
      Effect.flatMap(
        // Verification shares the authenticateMcpClient span.
        Effect.fnUntraced(function* (session) {
          if (session.subject !== MCP_CLIENT_SUBJECT || session.method !== "bearer-access-token") {
            return yield* new ServerAuthInvalidCredentialError({
              diagnostic: "Only MCP client sessions are accepted here.",
            });
          }
          const client = {
            sessionId: session.sessionId,
            label: session.client.label ?? "MCP client",
            access: session.scopes.includes(AuthOrchestrationOperateScope)
              ? (session.runtimeModeCeiling ?? "approval-required")
              : "read-only",
            peerLink: session.peerLink === true,
          } satisfies McpClientSession;
          if (session.peerLink !== true || session.expiresAt === undefined) return client;
          return {
            ...client,
            linkExpiresAt: yield* renewPeerLinkSession(session.sessionId, session.expiresAt),
          } satisfies McpClientSession;
        }),
      ),
      Effect.withSpan("EnvironmentAuth.authenticateMcpClient"),
    );
  };

  const revokeMcpClientToken: EnvironmentAuth["Service"]["revokeMcpClientToken"] = Effect.fn(
    "EnvironmentAuth.revokeMcpClientToken",
  )(function* (token) {
    const session = yield* sessions.verify(token).pipe(
      Effect.asSome,
      Effect.catchIf(SessionStore.isSessionCredentialInvalidError, () => Effect.succeedNone),
      Effect.mapError((cause) => new ServerAuthSessionCredentialValidationError({ cause })),
    );
    if (
      Option.isNone(session) ||
      session.value.subject !== MCP_CLIENT_SUBJECT ||
      session.value.method !== "bearer-access-token"
    ) {
      return false;
    }
    return yield* revokeSession(session.value.sessionId);
  });

  const issueMcpClientSession: EnvironmentAuth["Service"]["issueMcpClientSession"] = (input) =>
    sessions
      .issue({
        subject: MCP_CLIENT_SUBJECT,
        method: "bearer-access-token",
        scopes: mcpClientScopes(input.access),
        ttl: MCP_CLIENT_SESSION_TTL,
        ...(input.access === "read-only" ? {} : { runtimeModeCeiling: input.access }),
        peerLink: input.peerLink,
        client: { ...input.client, label: input.label, deviceType: "bot" },
      })
      .pipe(
        Effect.map((issued) => ({
          sessionId: issued.sessionId,
          token: issued.token,
          expiresAt: issued.expiresAt,
        })),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
        Effect.withSpan("EnvironmentAuth.issueMcpClientSession"),
      );

  const consumeMcpApprovalCode: EnvironmentAuth["Service"]["consumeMcpApprovalCode"] = (
    code,
    access,
    peerLink = false,
  ) =>
    resolveBootstrapGrant(code.trim(), {
      requiredScopes: mcpClientScopes(access),
      allowedSubject: `${peerLink ? PEER_LINK_PAIRING_SUBJECT_PREFIX : MCP_APPROVAL_SUBJECT_PREFIX}${access}`,
    }).pipe(
      Effect.catchTags({
        ServerAuthInvalidCredentialError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "unknown_or_used" })),
        ServerAuthConnectApprovalPendingError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "unknown_or_used" })),
        ServerAuthScopeNotGrantedError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "insufficient_scope" })),
      }),
      Effect.flatMap((grant) =>
        grant.method !== "one-time-token" && grant.method !== "reusable-dev-token"
          ? Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "not_a_pairing_code" }))
          : Effect.succeed(mcpApprovalLevel(grant.subject) ?? access),
      ),
      Effect.withSpan("EnvironmentAuth.consumeMcpApprovalCode"),
    );
  return {
    authenticateMcpClient,
    revokeMcpClientToken,
    issueMcpClientSession,
    consumeMcpApprovalCode,
  };
};

/** @public */
export const make = Effect.gen(function* () {
  const authContext = yield* makeAuthContext();
  const requestIdentity = makeRequestIdentity(authContext);
  const browserSessions = makeBrowserSessions(authContext, requestIdentity);
  const bootstrapGrants = yield* makeBootstrapGrants(authContext);
  const accessTokens = makeAccessTokens(authContext, bootstrapGrants);
  const pairingLinks = makePairingLinks(authContext);
  const connectDevices = makeConnectDevices(authContext, bootstrapGrants, pairingLinks);
  const sessionManagement = makeSessionManagement(authContext, pairingLinks);
  const clientSessions = makeClientSessions(
    authContext,
    bootstrapGrants,
    connectDevices,
    sessionManagement,
  );
  const webSocketAccess = makeWebSocketAccess(authContext, requestIdentity);
  const mcpAccess = makeMcpAccess(authContext, bootstrapGrants, sessionManagement);
  const { descriptor } = authContext;
  const { getSessionState, createBrowserSession } = browserSessions;
  const { exchangeBootstrapCredentialForAccessToken, renewAccessToken } = accessTokens;
  const { createPairingLink, listPairingLinks, revokePairingLink } = pairingLinks;
  const {
    issueConnectCredential,
    approveConnectDevice,
    connectRequestsShowingCode,
    listConnectDevices,
    revokeConnectDevice,
    connectDevicesShowingCode,
  } = connectDevices;
  const {
    issuePairingCredential,
    issueStartupPairingCredential,
    issueSession,
    listSessions,
    revokeSession,
  } = sessionManagement;
  const {
    listClientSessions,
    revokeClient,
    revokeClientSession,
    revokeOtherClientSessions,
    issueStartupPairingUrl,
  } = clientSessions;
  const { authenticateHttpRequest, authenticateWebSocketUpgrade, issueWebSocketTicket } =
    webSocketAccess;
  const {
    authenticateMcpClient,
    revokeMcpClientToken,
    issueMcpClientSession,
    consumeMcpApprovalCode,
  } = mcpAccess;

  return EnvironmentAuth.of({
    getDescriptor: Effect.fn("EnvironmentAuth.getDescriptor")(function () {
      return Effect.succeed(descriptor);
    }),
    getSessionState,
    createBrowserSession,
    exchangeBootstrapCredentialForAccessToken,
    renewAccessToken,
    createPairingLink,
    issueConnectCredential,
    approveConnectDevice,
    connectRequestsShowingCode,
    listConnectDevices,
    revokeConnectDevice,
    connectDevicesShowingCode,
    issuePairingCredential,
    issueStartupPairingCredential,
    listPairingLinks,
    revokePairingLink,
    issueSession,
    listSessions,
    revokeSession,
    listClientSessions,
    revokeClient,
    revokeClientSession,
    revokeOtherClientSessions,
    authenticateHttpRequest,
    authenticateWebSocketUpgrade,
    issueWebSocketTicket,
    issueStartupPairingUrl,
    authenticateMcpClient,
    revokeMcpClientToken,
    issueMcpClientSession,
    consumeMcpApprovalCode,
  });
});

export const layer = Layer.effect(EnvironmentAuth, make).pipe(
  Layer.provideMerge(PairingGrantStore.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(EnvironmentAuthPolicy.layer),
);

const layerStorage = Layer.mergeAll(ServerSecretStore.layer, SqlitePersistence.layerCliConfig);

export const layerRuntime = layer.pipe(
  Layer.provideMerge(layerStorage),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
);
