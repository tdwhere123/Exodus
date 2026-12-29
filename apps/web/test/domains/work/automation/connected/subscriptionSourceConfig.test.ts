import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  HOST_MEMORY_HISTORY,
  ObservationInstant,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  ConversationId,
  EntityVersion,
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
  forgePrepareRequest,
  newsDraft,
  newsPreviewRequest,
  buildWorkspaceFileIdentity,
  draftFromSubscription,
  emptySubscriptionSourceDraft,
  resolveSubscriptionIdentity,
  sourceFormPosture,
} from "~/domains/work/automation/sources/subscriptionSourceConfig";
import { buildCreateObservationSubscriptionPlan } from "~/domains/work/automation/connected/grantAndSubscriptionCommands";
import { matchesCreatedSubscription } from "~/domains/work/automation/connected/automationEditorSubmit";

it("limits both memory alert durations to the host history window", () => {
  const { maxSeconds } = HOST_MEMORY_HISTORY;
  const input = {
    sourceKind: "builtin.host-perception",
    ownerKind: "user_private",
    targetKey: "",
    catalog: null,
    subscriptionProjectId: null,
    draft: {
      ...emptySubscriptionSourceDraft(),
      hostMode: "memory",
      belowSeconds: String(maxSeconds),
      recoverSeconds: String(maxSeconds),
    },
  } as const;
  expect(resolveSubscriptionIdentity(input).ok).toBe(true);
  for (const field of ["belowSeconds", "recoverSeconds"]) {
    expect(
      resolveSubscriptionIdentity({
        ...input,
        draft: { ...input.draft, [field]: String(maxSeconds + 1) },
      }),
    ).toMatchObject({ ok: false, message: expect.stringContaining(String(maxSeconds)) });
  }
});

describe("project-bound subscriptions", () => {
  const projectId = ProjectId.make("project-forge");
  it("accepts a short-key receipt only with the confirmed host identity and matching owner", () => {
    const expected = {
      sourceKind: "builtin.pull-request",
      targetKey: "full-target",
      credentialScopeKey: "bound",
      filterDigest: "filters",
      projectId,
      ownerKind: "project",
      ownerId: projectId,
    } as const;
    const sub: ObservationSubscription = {
      ...expected,
      sourceKind: "pull_request",
      targetKey: "repo:github.com/org/app",
      subscriptionId: ObservationSubscriptionId.make("repo"),
      version: EntityVersion.make(1),
      status: "paused",
      schedule: null,
      nextDueAt: null,
      exclusiveBotId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    expect(matchesCreatedSubscription(sub, expected)).toBe(false);
    expect(matchesCreatedSubscription(sub, expected, expected.targetKey)).toBe(true);
    expect(matchesCreatedSubscription(sub, expected, "different")).toBe(false);
    expect(
      matchesCreatedSubscription({ ...sub, ownerId: "other" }, expected, expected.targetKey),
    ).toBe(false);
    expect(
      matchesCreatedSubscription({ ...sub, sourceKind: "issue" }, expected, expected.targetKey),
    ).toBe(false);
  });
  it.each([
    ["builtin.pull-request", "pull_request"],
    ["builtin.issue", "issue"],
  ] as const)(
    "uses only the checked %s binding and rejects stale project inputs",
    (kind, sourceKind) => {
      const catalog = [
        {
          kind,
          trustTier: "external_untrusted",
          configVersion: PositiveInt.make(1),
          supportedCoverageModes: ["latest_snapshot"],
          fields: [],
        },
      ] as const;
      const input = {
        sourceKind: kind,
        catalog,
        draft: emptySubscriptionSourceDraft(),
        targetKey: "repo:org/app",
        ownerKind: "project",
        subscriptionProjectId: projectId,
      } as const;
      expect(sourceFormPosture(sourceKind, catalog)).toBe("forge");
      expect(resolveSubscriptionIdentity(input).ok).toBe(false);
      const record = {
        targetKey: "host-target",
        credentialScopeKey: "host-scope",
        filterDigest: "host-filter",
      };
      const forge = { ...record, status: "ready", projectId, sourceKind, config: {} } as const;
      const draft = { ...input.draft, forge };
      expect(resolveSubscriptionIdentity({ ...input, draft })).toEqual({
        ok: true,
        precise: true,
        clearSchedule: true,
        ...record,
      });
      expect(
        resolveSubscriptionIdentity({ ...input, draft, subscriptionProjectId: "another" }).ok,
      ).toBe(false);
      expect(resolveSubscriptionIdentity({ ...input, draft, ownerKind: "user_private" }).ok).toBe(
        false,
      );
      expect(
        buildCreateObservationSubscriptionPlan(emptyDomainProjectionState, {
          requestId: "unchecked",
          sourceKind: kind,
          targetKey: "repo:org/app",
          projectId,
          ownerKind: "project",
        }).kind,
      ).toBe("invalid");
    },
  );

  it("retains host filters and intervals when changing an individual target", () => {
    const watchFilter = { includeDrafts: false, labels: ["green"] };
    const pr = {
      host: "github.com",
      repository: "org/app",
      number: "7",
      pollIntervalMs: 63000,
      watchFilter,
    };
    expect(forgePrepareRequest(projectId, "pull_request", pr)).toEqual({
      kind: "prepare",
      projectId,
      sourceKind: "pull_request",
      config: { ...pr, number: 7 },
    });
    const issue = { scope: "org/app", tracker: "github", filters: { assignees: ["me"] } };
    expect(forgePrepareRequest(projectId, "issue", { ...issue, issueKey: "", host: "" })).toEqual({
      kind: "prepare",
      projectId,
      sourceKind: "issue",
      config: issue,
    });
  });
});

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
  it("preserves non-preset fields and submits only the identity returned by the host", () => {
    const sourceKind = "external.news";
    const candidate = {
      targetKey: "https://example.org/feed",
      credentialScopeKey: "user:news",
      filterDigest: "opaque",
      name: "Blog",
      samples: [],
      keywords: [],
      titleIncludes: "",
      pollIntervalSeconds: 1234,
      maxItems: 7,
      state: "stored",
    } as const;
    const input = {
      sourceKind,
      targetKey: "",
      catalog: [
        {
          kind: sourceKind,
          trustTier: "external_untrusted",
          configVersion: PositiveInt.make(1),
          supportedCoverageModes: ["latest_snapshot"],
          fields: [],
        },
      ],
      draft: emptySubscriptionSourceDraft(),
      ownerKind: "user_private",
      subscriptionProjectId: null,
    } as const;
    expect(resolveSubscriptionIdentity(input).ok).toBe(false);
    const draft = { ...input.draft, ...newsDraft(candidate) };
    expect(newsPreviewRequest(draft)).toEqual({
      kind: "preview",
      feedUrl: candidate.targetKey,
      maxItems: 7,
      pollIntervalSeconds: 1234,
    });
    expect(resolveSubscriptionIdentity({ ...input, draft })).toEqual({
      ok: true,
      precise: true,
      clearSchedule: true,
      targetKey: candidate.targetKey,
      filterDigest: "opaque",
      credentialScopeKey: "user:news",
    });
  });
});

describe("registry posture", () => {
  it("edits a saved custom filter without confusing the connector and subscription versions", () => {
    const sourceKind = "external.releases";
    const entry = {
      kind: sourceKind,
      trustTier: "external_untrusted",
      configVersion: PositiveInt.make(3),
      supportedCoverageModes: ["latest_snapshot"],
      fields: [
        { name: "url", valueKind: "String", required: true },
        { name: "channel", valueKind: "String", required: true },
      ],
    } as const;
    const url = "https://example.org/releases.json";
    const input = {
      sourceKind,
      targetKey: "",
      catalog: [entry],
      draft: { ...emptySubscriptionSourceDraft(), registryValues: { channel: " beta ", url } },
      ownerKind: "user_private",
      subscriptionProjectId: null,
    } as const;
    const created = resolveSubscriptionIdentity(input);
    if (!created.ok || !created.precise) throw new Error("Expected a catalog identity");
    expect(created.filterDigest).toMatch(/^registry:v3:/);
    const time = ObservationInstant.make("2026-12-01T00:00:00.000Z");
    const saved: ObservationSubscription = {
      subscriptionId: ObservationSubscriptionId.make("release-list"),
      sourceKind,
      targetKey: created.targetKey,
      filterDigest: created.filterDigest,
      credentialScopeKey: created.credentialScopeKey,
      version: EntityVersion.make(7),
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      createdAt: time,
      updatedAt: time,
    };
    const draft = draftFromSubscription(saved);
    const edit = { ...input, draft, editingSubscription: saved };
    expect(draft.registryValues).toEqual({ url, channel: "beta" });
    expect(resolveSubscriptionIdentity(edit)).toEqual(created);
    const changed = resolveSubscriptionIdentity({
      ...edit,
      draft: { ...draft, registryValues: { ...draft.registryValues, channel: "nightly" } },
    });
    if (!changed.ok || !changed.precise) throw new Error("Expected the revised filter");
    expect(draftFromSubscription({ ...saved, ...changed }).registryValues).toEqual({
      url,
      channel: "nightly",
    });
    const upgraded = { ...edit, catalog: [{ ...entry, configVersion: PositiveInt.make(4) }] };
    expect(resolveSubscriptionIdentity(upgraded).ok).toBe(false);
    const damaged = draftFromSubscription({
      ...saved,
      filterDigest: saved.filterDigest.replace("beta", "stable"),
    });
    expect(damaged.registryValues).toEqual({});
    expect(resolveSubscriptionIdentity({ ...edit, draft: damaged }).ok).toBe(false);
    expect(
      resolveSubscriptionIdentity({ ...upgraded, draft: { ...draft, registryConfigVersion: 4 } }),
    ).toMatchObject({ ok: true, filterDigest: expect.stringMatching(/^registry:v4:/) });
  });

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
