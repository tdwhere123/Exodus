// @effect-diagnostics nodeBuiltinImport:off - locks the news filter digest to the connector's SHA-256.
import * as NodeCrypto from "node:crypto";

import {
  ConversationId,
  ObservationEventId,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import { bringObservationIntoConversation } from "~/domains/environment/observation/observationViewModel";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  externalSignInState,
  gmailAttemptOutcome,
  googleConnectorDesktopUrl,
  GOOGLE_AUTHORIZE_URL,
} from "~/domains/work/automation/sources/externalAccountModel";
import {
  buildNewsIdentity,
  buildWorkspaceFileIdentity,
  canonicalNewsFeedUrl,
  emptySubscriptionSourceDraft,
  resolveSubscriptionIdentity,
  sourceFormPosture,
} from "~/domains/work/automation/sources/subscriptionSourceConfig";

describe("workspace file subscription identity", () => {
  it("stores the canonical watch config and a precise filter", () => {
    const projectId = ProjectId.make("project-files");
    const built = buildWorkspaceFileIdentity({
      ownerKind: "project",
      subscriptionProjectId: projectId,
      draft: {
        ...emptySubscriptionSourceDraft(),
        directory: "/work/app",
        includeGlobs: "src/**, src/**",
        excludeGlobs: "dist/**",
        respectGitignore: false,
      },
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(JSON.parse(built.identity.targetKey)).toEqual({
      projectId,
      directory: "/work/app",
      includeGlobs: ["src/**"],
      excludeGlobs: ["dist/**"],
      respectGitignore: false,
      debounceMs: 400,
    });
    expect(built.identity.credentialScopeKey).toBe(projectId);
    expect(JSON.parse(built.identity.filterDigest)).toEqual({
      includeGlobs: ["src/**"],
      excludeGlobs: ["dist/**"],
      respectGitignore: false,
      debounceMs: 400,
    });
  });

  it("rejects a watch with neither a project nor a directory", () => {
    const built = buildWorkspaceFileIdentity({
      ownerKind: "user_private",
      subscriptionProjectId: null,
      draft: emptySubscriptionSourceDraft(),
    });
    expect(built.ok).toBe(false);
  });
});

describe("news subscription identity", () => {
  it("canonicalizes the feed URL and hashes the filter the connector expects", async () => {
    expect(canonicalNewsFeedUrl("https://Example.com/feed.xml#top")).toBe(
      "https://example.com/feed.xml",
    );
    expect(canonicalNewsFeedUrl("https://user:secret@example.com/feed.xml")).toBeUndefined();
    const built = await buildNewsIdentity({
      ...emptySubscriptionSourceDraft(),
      feedUrl: "https://Example.com/feed.xml",
      keywords: "Mars, mars",
      titleIncludes: "Launch",
      pollIntervalSeconds: 900,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const body = JSON.stringify({
      keywords: ["mars"],
      maxItems: 20,
      pollIntervalSeconds: 900,
      titleIncludes: "launch",
    });
    const digest = NodeCrypto.createHash("sha256").update(body, "utf8").digest("hex");
    expect(built.identity.targetKey).toBe("https://example.com/feed.xml");
    expect(built.identity.credentialScopeKey).toBe("user:news");
    expect(built.identity.filterDigest).toBe(`news:v1:${digest}:${body}`);
  });

  it("saves an RSS subscription from a LAN HTTP page without crypto.subtle", async () => {
    const cryptoObject = globalThis.crypto;
    Object.defineProperty(cryptoObject, "subtle", {
      configurable: true,
      get: () => undefined,
    });
    try {
      expect(globalThis.crypto.subtle).toBeUndefined();
      const identity = await resolveSubscriptionIdentity({
        sourceKind: "external.news",
        targetKey: "",
        catalog: [
          {
            kind: "external.news",
            trustTier: "external_untrusted",
            configVersion: PositiveInt.make(1),
            supportedCoverageModes: ["latest_snapshot"],
            fields: [],
          },
        ],
        draft: {
          ...emptySubscriptionSourceDraft(),
          feedUrl: "http://192.168.1.20:8080/rss.xml#latest",
          keywords: "Orbit",
          titleIncludes: "Night",
          pollIntervalSeconds: 900,
        },
        ownerKind: "user_private",
        subscriptionProjectId: null,
      });
      expect(identity.ok).toBe(true);
      if (!identity.ok || !identity.precise) return;
      const body = JSON.stringify({
        keywords: ["orbit"],
        maxItems: 20,
        pollIntervalSeconds: 900,
        titleIncludes: "night",
      });
      const digest = NodeCrypto.createHash("sha256").update(body, "utf8").digest("hex");
      expect(identity).toMatchObject({
        precise: true,
        clearSchedule: true,
        targetKey: "http://192.168.1.20:8080/rss.xml",
        credentialScopeKey: "user:news",
        filterDigest: `news:v1:${digest}:${body}`,
      });
    } finally {
      Reflect.deleteProperty(cryptoObject, "subtle");
    }
  });
});

describe("registry posture", () => {
  const calendar = {
    kind: "external.calendar" as const,
    trustTier: "external_untrusted" as const,
    configVersion: PositiveInt.make(1),
    supportedCoverageModes: ["latest_snapshot" as const],
    fields: [],
  };

  it("does not offer collection for an unconfigured calendar connector", async () => {
    expect(sourceFormPosture("external.calendar", [calendar])).toBe("collection-unavailable");
    const identity = await resolveSubscriptionIdentity({
      sourceKind: "external.calendar",
      targetKey: "primary",
      catalog: [calendar],
      draft: emptySubscriptionSourceDraft(),
      ownerKind: "user_private",
      subscriptionProjectId: null,
    });
    expect(identity.ok).toBe(false);
  });

  it("keeps legacy schedule subscriptions on their free-text target", async () => {
    const identity = await resolveSubscriptionIdentity({
      sourceKind: "builtin.schedule",
      targetKey: " morning ",
      catalog: null,
      draft: emptySubscriptionSourceDraft(),
      ownerKind: "user_private",
      subscriptionProjectId: null,
    });
    expect(identity).toMatchObject({ ok: true, precise: false, targetKey: "morning" });
  });
});

describe("external sign-in availability", () => {
  it("does not mistake a retained grant for a successful Gmail renewal", () => {
    const original = { status: "active", gmailGrantRevision: 10 } as const;
    expect(gmailAttemptOutcome(undefined, original)).toBe("connected");
    expect(gmailAttemptOutcome(10, original)).toBe("unchanged");
    expect(gmailAttemptOutcome(null, original)).toBe("renewed");
    expect(gmailAttemptOutcome(9, original)).toBe("renewed");
    expect(gmailAttemptOutcome(10, { status: "pending", gmailGrantRevision: null })).toBe(
      "unchanged",
    );
    expect(gmailAttemptOutcome(undefined, { status: "pending" })).toBe("failed");
  });

  it("chooses host or custom desktop clients only when a Gmail callback is supported", () => {
    const input = { desktopClient: { configured: false }, clientId: "", redirectUri: "" };
    expect(externalSignInState(input)).toBe("unavailable");
    expect(externalSignInState({ ...input, desktopClient: { configured: true } })).toBe("desktop");
    expect(externalSignInState({ ...input, clientId: "fixture.apps.googleusercontent.com" })).toBe(
      "desktop",
    );
    expect(externalSignInState({ ...input, clientId: "invalid" })).toBe("invalid-desktop-client");
    expect(
      externalSignInState({
        ...input,
        clientId: "own",
        redirectUri: "https://app.example/callback",
      }),
    ).toBe("ready");
    expect(
      externalSignInState({
        ...input,
        desktopClient: { configured: true },
        redirectUri: "https://app.example/callback",
      }),
    ).toBe("unavailable");
  });

  it("opens only an exact Gmail readonly desktop callback for this attempt", () => {
    const gmailDesktopUrl = (url: string, state: string) =>
      googleConnectorDesktopUrl(url, state, "https://www.googleapis.com/auth/gmail.readonly");
    const url = new URL(GOOGLE_AUTHORIZE_URL);
    url.search = new URLSearchParams({
      response_type: "code",
      state: "current",
      code_challenge: "fixture",
      code_challenge_method: "S256",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
      redirect_uri: "http://127.0.0.1:53010/callback",
    }).toString();
    expect(gmailDesktopUrl(url.href, "current")).toBe(url.href);
    expect(gmailDesktopUrl(url.href, "other")).toBeUndefined();
    expect(
      gmailDesktopUrl(url.href.replace("accounts.google.com", "fixture.invalid"), "current"),
    ).toBeUndefined();
    expect(gmailDesktopUrl(url.href + "&state=current", "current")).toBeUndefined();
    expect(
      gmailDesktopUrl(url.href.replace("127.0.0.1", "example.test"), "current"),
    ).toBeUndefined();
    const calendarScope = "https://www.googleapis.com/auth/calendar.readonly";
    expect(googleConnectorDesktopUrl(url.href, "current", calendarScope)).toBeUndefined();
    url.searchParams.set("scope", calendarScope);
    expect(googleConnectorDesktopUrl(url.href, "current", calendarScope)).toBe(url.href);
    expect(gmailDesktopUrl(url.href, "current")).toBeUndefined();
    url.searchParams.set("scope", "openid");
    expect(gmailDesktopUrl(url.href, "current")).toBeUndefined();
  });

  it("stays unavailable without a capable host until an advanced client ID and redirect URI are present", () => {
    expect(externalSignInState({ clientId: "", redirectUri: "" })).toBe("unavailable");
    expect(externalSignInState({ clientId: "client", redirectUri: "" })).toBe("needs-redirect");
    expect(
      externalSignInState({ clientId: "client", redirectUri: "https://app.example/callback" }),
    ).toBe("ready");
  });
});

describe("bringing an observation into the conversation", () => {
  it("writes the current draft and leaves the interaction target unchanged", () => {
    const store = createInteractionTargetStore({ storage: null });
    const conversationId = ConversationId.make("conv-current");
    store.setExplicitTarget({ conversationId }, "user-select");
    store.setDraftText(conversationId, "Draft");
    const setExplicitTarget = store.setExplicitTarget;
    let explicitCalls = 0;
    store.setExplicitTarget = (...args) => {
      explicitCalls += 1;
      return setExplicitTarget(...args);
    };
    const result = bringObservationIntoConversation(store, {
      subscriptionId: ObservationSubscriptionId.make("sub-files"),
      eventId: ObservationEventId.make("evt-files"),
      label: "created notes.md",
      excerpt: "created notes.md",
    });
    expect(result).toEqual({ inserted: true, conversationId });
    expect(explicitCalls).toBe(0);
    expect(store.getActiveTarget()).toEqual({ conversationId });
    expect(store.getDraft(conversationId)?.selection?.resource).toMatchObject({
      kind: "observation",
      subscriptionId: "sub-files",
      eventId: "evt-files",
    });
    expect(store.getDraft(conversationId)?.text).toBe("Draft");
  });
});
