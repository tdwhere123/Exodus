import { RegistryContext } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@exodus/client-runtime/host/connection";
import type { RpcSession, WsRpcProtocolClient } from "@exodus/client-runtime/transport/rpc";
import * as PullRequestDiffLoader from "@exodus/client-runtime/workspace/source-control/pull-request/diff-http";
import { AuthSourceControlWriteScope, type AuthSessionState } from "@exodus/contracts/access";
import { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { PrResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type {
  PullRequestActivity,
  PullRequestCommentInput,
  PullRequestChecks,
  PullRequestDetail,
  PullRequestDiffResult,
  PullRequestListResult,
  PullRequestRef,
} from "@exodus/contracts/workspace";
import { PullRequestOperationError } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  ConnectedPullRequestView,
  type PullRequestWorkbenchQueryOverride,
} from "~/domains/environment/secondary/PullRequestResourceView";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createViewRef, getActiveResourceView } from "~/space/spaceLayout";
import { createSpaceStore } from "~/space/spaceStore";
import { SpaceWorkspace } from "~/space/SpaceWorkspace";
import { makeIssueBrowserResource, makePullRequestBrowserResource } from "~/space/viewRegistry";
import type { EnvironmentQueryView } from "~/rpc/environmentQuery";
import { act, render } from "../../../render";
import "~/space/space.css";

vi.mock("~/connection/runtime", async () => {
  const { suspend } = await import("effect/Layer");
  const { Atom } = await import("effect/reactivity");
  return { connectionAtomRuntime: Atom.runtime(suspend(makeConnectionFixtureLayer)) };
});
vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"] });

const ENV_ID = EnvironmentId.make("env-browser");
const OTHER_ENV_ID = EnvironmentId.make("env-other-browser");
const PROJECT_ID = ProjectId.make("proj-browser");
const CONV_ID = ConversationId.make("conv-active");

const PR_42: PrResourceRef = {
  kind: "pr",
  projectId: PROJECT_ID,
  host: "github.com",
  repository: "exodus/app",
  number: 42,
};

const PR_99: PrResourceRef = {
  ...PR_42,
  number: 99,
};

function makeQuery<A>(
  data: A | null,
  overrides?: Partial<EnvironmentQueryView<A, unknown>>,
): EnvironmentQueryView<A, unknown> {
  return {
    data,
    dataUpdatedAt: data ? 100 : 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: data !== null,
    refresh: vi.fn(),
    ...overrides,
  };
}

function makeDetail(overrides?: Partial<PullRequestDetail>): PullRequestDetail {
  return {
    provider: "github",
    capabilities: {
      comment: connectionFixture.canWrite,
      diff: true,
      search: false,
      mergeMethods: [],
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      actions: [],
      reviewers: { request: false, listCandidates: false },
      labels: false,
      reactions: false,
      stackActions: false,
    },
    viewerPermissions: {
      comment: connectionFixture.canWrite,
      verdicts: [],
      actions: [],
      labels: false,
      requestReviewers: false,
      resolve: false,
    },
    projectId: PROJECT_ID,
    projectTitle: "Exodus",
    workspaceRoot: "/workspace/exodus",
    repository: "exodus/app",
    number: 42,
    title: "Polish Git workbench and PR view",
    body: "Read-only summary for reviewers.",
    url: "https://github.com/exodus/app/pull/42",
    author: { login: "lin", name: "Lin", avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 64,
    deletions: 12,
    changedFiles: 2,
    headBranch: "feat/git-pr-polish",
    baseBranch: "main",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-02T16:00:00.000Z",
    observedAt: 100,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [
      {
        name: "web-typecheck",
        status: "success",
        description: "Passed",
        url: "https://ci.example/typecheck",
        required: true,
      },
      {
        name: "web-browser-tests",
        status: "failure",
        description: "1 snapshot mismatch",
        url: "https://ci.example/browser",
        required: true,
      },
    ],
    mergeCapabilities: {
      merge: false,
      squash: true,
      rebase: false,
    },
    ...overrides,
  } as PullRequestDetail;
}

const SAMPLE_DIFF: PullRequestDiffResult = {
  patch: [
    "diff --git a/apps/web/src/alpha.ts b/apps/web/src/alpha.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/apps/web/src/alpha.ts",
    "@@ -0,0 +1,2 @@",
    "+export const alpha = 1;",
    "+export const beta = 2;",
    "",
  ].join("\n"),
  truncated: false,
  nextCursor: null,
};

function fixtureName(environmentId: EnvironmentId, input: PullRequestRef) {
  return `${environmentId}-${input.host}-${input.repository.replace("/", "-")}-${input.number}`;
}

const connectionFixture = {
  canWrite: false,
  activity: (): PullRequestActivity => ({
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: [],
  }),
  comment: (_input: PullRequestCommentInput): Effect.Effect<void, PullRequestOperationError> =>
    Effect.void,
  detail: (environmentId: EnvironmentId, input: PullRequestRef) =>
    Promise.resolve(
      makeDetail({
        repository: input.repository,
        number: input.number,
        title: fixtureName(environmentId, input),
        checks: [],
      }),
    ),
};

const makeSupervisor = Effect.fn("PullRequestViewTest.makeSupervisor")(function* (
  environmentId: EnvironmentId,
) {
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: environmentId,
    httpBaseUrl: "http://pr-fixture.invalid",
    wsBaseUrl: "ws://pr-fixture.invalid",
  });
  const client = {
    [WS_METHODS.pullRequestsDetail]: (input: PullRequestRef) =>
      Effect.promise(() => connectionFixture.detail(environmentId, input)),
    [WS_METHODS.pullRequestsChecks]: (input: PullRequestRef) =>
      Effect.succeed({
        observedAt: 100,
        state: "open",
        checks: [
          {
            name: `${fixtureName(environmentId, input)}-check`,
            status: "pending",
            description: null,
            url: null,
          },
        ],
      } satisfies PullRequestChecks),
    [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
    [WS_METHODS.pullRequestsActivity]: () => Effect.sync(() => connectionFixture.activity()),
    [WS_METHODS.pullRequestsComment]: (input: PullRequestCommentInput) =>
      connectionFixture.comment(input),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession = {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: () => Stream.never,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    closed: Effect.never,
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
    }),
    session: yield* SubscriptionRef.make<Option.Option<RpcSession>>(Option.some(session)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
      Option.some({
        environmentId,
        label: target.label,
        httpBaseUrl: target.httpBaseUrl,
        socketUrl: target.wsBaseUrl,
        httpAuthorization: null,
        target,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
});

function makeConnectionFixtureLayer() {
  return Layer.mergeAll(
    Layer.effect(
      EnvironmentRegistry.EnvironmentRegistry,
      Effect.gen(function* () {
        const primary = yield* makeSupervisor(ENV_ID);
        const other = yield* makeSupervisor(OTHER_ENV_ID);
        const supervisor = (environmentId: EnvironmentId) =>
          environmentId === OTHER_ENV_ID ? other : primary;
        return EnvironmentRegistry.EnvironmentRegistry.of({
          entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
            new Map([[ENV_ID, { target: primary.target, profile: Option.none(), enabled: true }]]),
          ),
          run: (environmentId, effect) =>
            Effect.provideService(
              effect,
              EnvironmentSupervisor.EnvironmentSupervisor,
              supervisor(environmentId),
            ),
          followStream: (environmentId, stream) =>
            Stream.provideService(
              stream,
              EnvironmentSupervisor.EnvironmentSupervisor,
              supervisor(environmentId),
            ),
        } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      }),
    ),
    Layer.succeed(PullRequestDiffLoader.PullRequestDiffLoader, {
      load: (prepared, input) => {
        const name = fixtureName(prepared.environmentId, input);
        return Effect.succeed({
          ...SAMPLE_DIFF,
          patch: SAMPLE_DIFF.patch.replaceAll("alpha.ts", `${name}.ts`),
        });
      },
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          const scopes = connectionFixture.canWrite ? [AuthSourceControlWriteScope] : [];
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              localSubjectId: "pr-fixture-subject",
              authenticated: true,
              scopes,
              permissions: scopes,
              auth: {
                policy: "remote-reachable",
                bootstrapMethods: [],
                sessionMethods: [],
                sessionCookieName: "test",
              },
            } satisfies AuthSessionState),
          );
        }),
      ),
    ),
  );
}

describe("PullRequestResourceView browser interactions", () => {
  it("names known check results in the list and leaves missing results unreported", async () => {
    const base = { ...makeDetail(), host: "github.com", viewerReviewRequested: false };
    const list = makeQuery<PullRequestListResult>({
      providers: [],
      viewers: {},
      errors: [],
      nextCursors: {},
      truncated: false,
      entries: [
        { ...base, checksState: "passing" },
        { ...base, number: 43, checksState: "failing" },
        { ...base, number: 44, checksState: "pending" },
        { ...base, number: 45 },
      ],
    });
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedPullRequestView
          resource={makePullRequestBrowserResource(PROJECT_ID)}
          environmentId={ENV_ID}
          container="resources"
          visible
          queries={{
            list,
            detail: makeQuery(base),
            checks: makeQuery<PullRequestChecks | null>(null),
            diff: makeQuery(SAMPLE_DIFF),
          }}
        />
      </GTProvider>,
    );
    const rows = screen.container.querySelectorAll('[data-slot="sc-list-row"]');
    expect(
      Array.from(rows, (row) => row.querySelector('[data-slot="pr-list-checks"]')?.textContent),
    ).toEqual(["Checks passed", "Checks failed", "Checks pending", undefined]);
  });

  it("keeps the draft after a forge denial and shows a successful comment from refreshed activity", async () => {
    connectionFixture.canWrite = true;
    using _reset = {
      [Symbol.dispose]: () => {
        connectionFixture.canWrite = false;
      },
    };
    let posted: PullRequestActivity["comments"] = [];
    using read = vi.spyOn(connectionFixture, "activity").mockImplementation(() => ({
      comments: posted,
      commentCount: posted.length,
      commentsTruncated: false,
      reviewThreads: [],
      commits: [],
    }));
    using write = vi
      .spyOn(connectionFixture, "comment")
      .mockImplementationOnce(() =>
        Effect.fail(
          new PullRequestOperationError({
            operation: "comment",
            detail: "Comment permission denied by the forge.",
          }),
        ),
      )
      .mockImplementationOnce((input) =>
        Effect.sync(() => {
          posted = [
            {
              id: "comment-1",
              kind: "issue-comment",
              author: null,
              body: input.body,
              createdAt: "2026-12-04T10:00:00.000Z",
              path: null,
              url: null,
              reviewState: null,
            },
          ];
        }),
      );
    const registry = AtomRegistry.make();
    using _cleanup = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConnectedPullRequestView
            resource={PR_42}
            environmentId={ENV_ID}
            container="resources"
            visible
          />
        </GTProvider>
      </RegistryContext.Provider>,
    );
    const draft = screen.getByRole("textbox", { name: "Post comment" });
    const post = screen.getByRole("button", { name: "Post comment" });
    await draft.fill("Review comments belong to the forge.");
    await post.click();
    await expect
      .element(
        screen.getByText(
          "Pull request operation comment failed: Comment permission denied by the forge.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect.element(draft).toHaveValue("Review comments belong to the forge.");
    await post.click();
    await expect
      .element(screen.getByText("Review comments belong to the forge.", { exact: true }))
      .toBeVisible();
    await expect.element(draft).toHaveValue("");
    await expect
      .element(
        screen.getByText(
          "This forge does not support review thread replies, resolving review threads, and reactions.",
        ),
      )
      .toBeVisible();
    expect(write).toHaveBeenCalledTimes(2);
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
  it("opens a changed file and adds a structured PR reference to the active draft without sending", async () => {
    const interactionStore = createInteractionTargetStore({ storage: null });
    interactionStore.setExplicitTarget({ conversationId: CONV_ID }, "user-select");
    const richDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Please review", marks: [{ type: "bold" }] }],
        },
      ],
    };
    interactionStore.setDraftText(CONV_ID, "Please review", richDoc);
    const otherTarget = ConversationId.make("conv-other");
    interactionStore.setDraftText(otherTarget, "Other draft");
    const otherDraft = interactionStore.getDraft(otherTarget);
    using setComposerSendState = vi.spyOn(interactionStore, "setComposerSendState");

    const spaceStore = createSpaceStore({ storage: null });
    using _cleanupSpace = { [Symbol.dispose]: () => spaceStore.dispose() };
    const onOpenExternal = vi.fn();
    const detailRefresh = vi.fn();
    const checksRefresh = vi.fn();
    const diffRefresh = vi.fn();

    const queries: PullRequestWorkbenchQueryOverride = {
      detail: makeQuery(makeDetail(), { refresh: detailRefresh }),
      checks: makeQuery<PullRequestChecks | null>(null, { refresh: checksRefresh }),
      diff: makeQuery(SAMPLE_DIFF, { refresh: diffRefresh }),
    };

    await using screen = await render(
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ height: 640, width: 620 }}>
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConnectedPullRequestView
            resource={PR_42}
            container="resources"
            visible
            environmentId={ENV_ID}
            interactionStore={interactionStore}
            spaceStore={spaceStore}
            onOpenExternal={onOpenExternal}
            queries={queries}
          />
        </GTProvider>
      </div>,
    );

    await expect.element(screen.getByText("Polish Git workbench and PR view")).toBeVisible();
    await expect.element(screen.getByText("web-browser-tests")).toBeVisible();

    // Collapse checks strip.
    await screen.getByRole("button", { name: /Checks/i }).click();
    await expect.element(screen.getByText("web-browser-tests")).not.toBeInTheDocument();

    // Open changed file in Space.
    await screen.getByRole("button", { name: /alpha\.ts/i }).click();
    expect(
      getActiveResourceView(spaceStore.getSnapshot().effectiveLayout.resources, 0)?.resource,
    ).toEqual({ kind: "file", projectId: PROJECT_ID, path: "apps/web/src/alpha.ts" });

    await screen.getByRole("button", { name: /Reference in chat/i }).click();
    expect(interactionStore.getActiveTarget()).toEqual({ conversationId: CONV_ID });
    expect(interactionStore.getDraft(CONV_ID)).toMatchObject({
      text: "Please review",
      richDoc,
      selection: { resource: PR_42, label: "PR #42 (exodus/app)", excerpt: "" },
    });
    expect(interactionStore.getDraft(otherTarget)).toEqual(otherDraft);
    expect(setComposerSendState).not.toHaveBeenCalled();

    // Open external link and refresh.
    await screen.getByRole("button", { name: /Open external link/i }).click();
    expect(onOpenExternal).toHaveBeenCalledWith("https://github.com/exodus/app/pull/42");

    await screen.getByRole("button", { name: /Refresh pull request/i }).click();
    expect(detailRefresh).toHaveBeenCalledTimes(1);
    expect(checksRefresh).toHaveBeenCalledTimes(1);
    expect(diffRefresh).toHaveBeenCalledTimes(1);
  });

  it("retries partial failure and avoids leaking stale PR data on target switch", async () => {
    const diffRefresh = vi.fn();
    const staleDetail = makeQuery(makeDetail({ number: 42, title: "Old PR 42 title" }));

    function Harness() {
      const [resource, setResource] = useState<PrResourceRef>(PR_42);
      const queries: PullRequestWorkbenchQueryOverride = {
        detail: staleDetail,
        checks: makeQuery<PullRequestChecks | null>(null),
        diff: makeQuery<PullRequestDiffResult>(null, {
          error: "Diff endpoint timed out",
          refresh: diffRefresh,
        }),
      };
      return (
        <div data-exodus-shell="" data-exodus-theme="dark" style={{ height: 640, width: 620 }}>
          <button type="button" onClick={() => setResource(PR_99)}>
            Switch to PR 99
          </button>
          <GTProvider locale="en" translations={{ en: {} }}>
            <ConnectedPullRequestView
              resource={resource}
              container="resources"
              visible
              environmentId={ENV_ID}
              queries={queries}
            />
          </GTProvider>
        </div>
      );
    }

    await using screen = await render(<Harness />);

    await expect.element(screen.getByText("Old PR 42 title")).toBeVisible();
    await expect.element(screen.getByText("Changed files could not be loaded.")).toBeVisible();

    await screen.getByRole("button", { name: "Retry" }).click();
    expect(diffRefresh).toHaveBeenCalledTimes(1);

    // Switching to PR #99 while detail query still carries PR #42 drops stale content cleanly.
    await screen.getByRole("button", { name: "Switch to PR 99" }).click();
    await expect.element(screen.getByText("#99")).toBeVisible();
    await expect.element(screen.getByText("Old PR 42 title")).not.toBeInTheDocument();
  });

  it("restores the Issue shortcut on a PR when its companion tab closes", async () => {
    const store = createSpaceStore({
      storage: null,
      viewManifests: EXODUS_VIEW_MANIFESTS.filter(({ kind }) => kind === "pr" || kind === "issue"),
    });
    using _cleanupStore = { [Symbol.dispose]: () => store.dispose() };
    const registry = AtomRegistry.make();
    using _cleanupRegistry = { [Symbol.dispose]: () => registry.dispose() };
    const issue = makeIssueBrowserResource(PROJECT_ID);
    store.addViewToResources(issue);
    store.addViewToResources(PR_42);
    store.setResourcesCollapsed(false);
    await using screen = await render(
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ height: 680, width: 1410 }}>
        <RegistryContext.Provider value={registry}>
          <GTProvider locale="en" translations={{ en: {} }}>
            <SpaceWorkspace store={store} activeConversationId={null} />
          </GTProvider>
        </RegistryContext.Provider>
      </div>,
    );
    const heading = screen.getByRole("heading", { name: fixtureName(ENV_ID, PR_42) });
    await expect.element(heading).toBeVisible();
    const toolbar = () => screen.container.querySelector('[data-slot="pr-toolbar"]');
    expect(toolbar()?.textContent).not.toContain("Issues");
    await act(() => store.closeView("resources", createViewRef(issue).identityKey));
    await expect.poll(() => toolbar()?.textContent).toContain("Issues");
  });

  it("loads an enabled PR once and restores its node when the narrow workbench is reopened", async () => {
    const prManifest = EXODUS_VIEW_MANIFESTS.find((manifest) => manifest.kind === "pr")!;
    const load = vi.fn(prManifest.load);
    const store = createSpaceStore({
      storage: null,
      viewManifests: [{ ...prManifest, defaultEnabled: false, load }],
    });
    using _cleanupStore = { [Symbol.dispose]: () => store.dispose() };
    const registry = AtomRegistry.make();
    using _cleanupRegistry = { [Symbol.dispose]: () => registry.dispose() };
    using readDetail = vi.spyOn(connectionFixture, "detail");
    store.openResourceInTemporaryLayer(PR_42);

    const workspace = (width: number) => (
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ height: 680, width }}>
        <RegistryContext.Provider value={registry}>
          <GTProvider locale="en" translations={{ en: {} }}>
            <SpaceWorkspace store={store} activeConversationId={null} />
          </GTProvider>
        </RegistryContext.Provider>
      </div>
    );
    await using screen = await render(workspace(1410));

    await expect.element(screen.getByRole("button", { name: "Enable view" })).toBeVisible();
    expect(load).not.toHaveBeenCalled();
    expect(readDetail).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Enable view" }).click();
    const name = fixtureName(ENV_ID, PR_42);
    const heading = screen.getByRole("heading", { name });
    await expect.element(heading).toBeVisible();
    await expect.element(screen.getByText(`${name}-check`, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(`${name}.ts`, { exact: true })).toBeVisible();
    const node = heading.element();
    expect(load).toHaveBeenCalledTimes(1);

    await screen.rerender(workspace(540));
    const sheet = screen.getByRole("dialog", { name: "Resource panel" });
    await expect.poll(() => node.closest("[data-ex-keepalive-parking]")).not.toBeNull();
    await expect.element(sheet).not.toBeInTheDocument();
    await act(() => store.setResourcesCollapsed(false));
    const sheetHeading = sheet.getByRole("heading", { name });
    await expect.element(sheetHeading).toBeVisible();
    expect(sheetHeading.element()).toBe(node);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it.each([
    { axis: "environment", environmentId: OTHER_ENV_ID, resource: PR_42 },
    {
      axis: "repository",
      environmentId: ENV_ID,
      resource: { ...PR_42, repository: "exodus/docs" },
    },
    { axis: "host", environmentId: ENV_ID, resource: { ...PR_42, host: "forge.example.test" } },
    { axis: "number", environmentId: ENV_ID, resource: PR_99 },
  ])("ignores a late read for the previous $axis", async ({ environmentId, resource }) => {
    const pendingOld = Promise.withResolvers<PullRequestDetail>();
    const pendingNew = Promise.withResolvers<PullRequestDetail>();
    const initialRead = connectionFixture.detail;
    const originalName = fixtureName(ENV_ID, PR_42);
    const nextName = fixtureName(environmentId, resource);
    using readDetail = vi
      .spyOn(connectionFixture, "detail")
      .mockImplementation((env, input) =>
        fixtureName(env, input) === originalName ? pendingOld.promise : pendingNew.promise,
      );
    readDetail.mockImplementationOnce(initialRead);
    const registry = AtomRegistry.make();
    using _cleanupRegistry = { [Symbol.dispose]: () => registry.dispose() };
    const view = (env: EnvironmentId, ref: PrResourceRef) => (
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ height: 640, width: 620 }}>
        <RegistryContext.Provider value={registry}>
          <GTProvider locale="en" translations={{ en: {} }}>
            <ConnectedPullRequestView
              resource={ref}
              environmentId={env}
              container="resources"
              visible
            />
          </GTProvider>
        </RegistryContext.Provider>
      </div>
    );
    await using screen = await render(view(ENV_ID, PR_42));
    await expect.element(screen.getByRole("heading", { name: originalName })).toBeVisible();
    await expect.element(screen.getByText(`${originalName}-check`, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(`${originalName}.ts`, { exact: true })).toBeVisible();

    await screen.getByRole("button", { name: "Refresh pull request" }).click();
    await expect.poll(() => readDetail.mock.calls.length).toBe(2);
    await screen.rerender(view(environmentId, resource));

    await expect.element(screen.getByLabelText("Loading pull request")).toBeVisible();
    await expect.element(screen.getByText(originalName, { exact: true })).not.toBeInTheDocument();
    await expect
      .element(screen.getByText(`${originalName}-check`, { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText(`${originalName}.ts`, { exact: true }))
      .not.toBeInTheDocument();
    await expect.poll(() => readDetail.mock.calls.length).toBe(3);

    await act(async () => pendingNew.resolve(await initialRead(environmentId, resource)));
    await expect.element(screen.getByRole("heading", { name: nextName })).toBeVisible();
    await expect.element(screen.getByText(`${nextName}-check`, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(`${nextName}.ts`, { exact: true })).toBeVisible();

    await act(() => pendingOld.resolve(makeDetail({ title: "Late result for the previous PR" })));
    await expect.element(screen.getByRole("heading", { name: nextName })).toBeVisible();
    await expect
      .element(screen.getByText("Late result for the previous PR"))
      .not.toBeInTheDocument();
  });

  it("retries a failed detail read before loading dependent checks and files", async () => {
    const refreshDetail = vi.fn();
    const refreshChecks = vi.fn();
    const refreshDiff = vi.fn();
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedPullRequestView
          resource={PR_42}
          environmentId={ENV_ID}
          container="resources"
          visible
          queries={{
            detail: makeQuery<PullRequestDetail>(null, {
              error: "Unexpected server failure",
              refresh: refreshDetail,
            }),
            checks: makeQuery<PullRequestChecks | null>(null, { refresh: refreshChecks }),
            diff: makeQuery<PullRequestDiffResult>(null, { refresh: refreshDiff }),
          }}
        />
      </GTProvider>,
    );

    await expect.element(screen.getByText("Unable to load pull request")).toBeVisible();
    await screen.getByRole("button", { name: "Retry" }).click();
    expect(refreshDetail).toHaveBeenCalledTimes(1);
    expect(refreshChecks).not.toHaveBeenCalled();
    expect(refreshDiff).not.toHaveBeenCalled();
  });
});
