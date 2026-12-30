import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  CreateBotCommand,
  botAppearanceKey,
  normalizeBotLook,
  parseBotLook,
} from "@exodus/contracts/bot";
import {
  draftFromLook,
  isLookTaken,
  occupiedBotLooks,
  retargetBotLook,
} from "~/domains/relations/avatar/botLookDraft";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import { CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  Bot,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ReceiptId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mockedState = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  projectionStatus: "ready" as "idle" | "loading" | "ready" | "error",
  projectionState: undefined as unknown,
  projectionError: null as unknown,
  providers: [] as ReadonlyArray<ServerProvider> | null,
  dispatch: vi.fn(),
}));

vi.mock("~/environments/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => mockedState.environmentId,
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    useExodusDomainProjection: () => ({
      status: mockedState.projectionStatus,
      state: mockedState.projectionState ?? emptyDomainProjectionState,
      error: mockedState.projectionError,
    }),
    useExodusDispatchCommand: () => mockedState.dispatch,
  };
});

vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: () => ({ data: null, failure: null }),
}));

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => mockedState.providers,
}));

import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import { OnboardingFlow } from "~/domains/relations/onboarding/OnboardingFlow";
import {
  buildOnboardingCreateBotEnvelope,
  deriveOnboardingModelsFromProviders,
  isProviderAwaitingInitialCheck,
  isProviderDiscoveryFailed,
  NEIGHBOR_IDENTITY_COLORS,
  resolveOnboardingAvatarValue,
  resolveOnboardingCreateReceipt,
  resolveOnboardingIdentityColor,
  resolveOnboardingModelCatalogState,
  resolveOnboardingModelsInput,
} from "~/domains/relations/onboarding/onboardingTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async () => ({}),
});

const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeReceipt = Schema.decodeUnknownSync(CommandReceipt);
const PI_INSTANCE = ProviderInstanceId.make("pi");
const T0 = "2026-11-30T00:00:00.000Z";

function decodeCreateBotReceipt(input: unknown): CommandReceipt<"bot.create"> {
  const receipt = decodeReceipt(input);
  if (receipt.command !== "bot.create") {
    throw new Error(`Expected bot.create receipt, got ${receipt.command}`);
  }
  return receipt;
}

function render(node: ReactNode, locale = "en") {
  return renderToStaticMarkup(
    <GTProvider locale={locale} translations={{ en: {}, zh: {} }}>
      {node}
    </GTProvider>,
  );
}

function makePiProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: PI_INSTANCE,
    driver: PI_DRIVER_KIND,
    displayName: "Pi",
    enabled: true,
    installed: true,
    version: "1.6.0",
    status: "ready",
    auth: { status: "authenticated", type: "pi" },
    checkedAt: T0,
    models: [
      { slug: "default", name: "Pi default", isCustom: false, capabilities: null },
      {
        slug: "anthropic/claude-sonnet",
        name: "Claude Sonnet",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return decodeBot({
    botId: BotId.make("bot-mira"),
    name: "Mira",
    avatar: "mira",
    identityColor: "sage",
    defaultModel: null,
    lifecycle: "active",
    deletionBarrierAt: null,
    isMain: true,
    version: EntityVersion.make(1),
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

describe("OnboardingFlow model & envelope helpers", () => {
  it("derives ready Pi models while excluding default placeholders, unauthenticated providers, and non-Pi drivers", () => {
    const summary = deriveOnboardingModelsFromProviders([
      makePiProvider(),
      makePiProvider({
        instanceId: ProviderInstanceId.make("pi-unauth"),
        displayName: "Pi Secondary",
        auth: { status: "unauthenticated" },
        models: [
          {
            slug: "openai/gpt-5",
            name: "GPT-5",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
      makePiProvider({
        instanceId: ProviderInstanceId.make("non-pi"),
        driver: ProviderDriverKind.make("custom"),
        models: [{ slug: "custom/model", name: "Custom", isCustom: false, capabilities: null }],
      }),
    ]);

    expect(summary.providers).toHaveLength(2);
    expect(summary.providers[0]).toMatchObject({
      instanceId: PI_INSTANCE,
      ready: true,
      readyModelCount: 1,
    });
    expect(summary.providers[1]).toMatchObject({
      ready: false,
      authStatus: "unauthenticated",
      readyModelCount: 0,
    });
    expect(summary.models).toEqual([
      {
        id: "pi:anthropic/claude-sonnet",
        label: "Claude Sonnet",
        selection: {
          instanceId: PI_INSTANCE,
          model: "anthropic/claude-sonnet",
          effort: "medium",
        },
        providerName: "Pi",
        isDefault: true,
      },
    ]);

    const merged = resolveOnboardingModelsInput(
      [
        makePiProvider({ models: [] }),
        {
          id: "manual:openai/gpt-5",
          label: "GPT-5",
          selection: { instanceId: PI_INSTANCE, model: "openai/gpt-5", effort: "low" },
        },
      ],
      undefined,
    );
    expect(merged.providers).toHaveLength(1);
    expect(merged.models.map((item) => item.id)).toEqual(["manual:openai/gpt-5"]);
  });

  it("submits the native gesture and exact outfit shown by the onboarding picker", () => {
    for (const outfit of [19, 20, 21, 22, 23]) {
      const look = {
        ...parseBotLook("mira")!,
        hair: 2,
        hairColor: 2,
        skin: 1,
        outfit,
        color: 8,
        accessories: 1,
      };
      const envelope = buildOnboardingCreateBotEnvelope({
        requestId: "req-custom-look",
        name: "Aster",
        portrait: draftFromLook(look),
        defaultModel: null,
      });
      expect(parseBotLook(envelope.payload.avatar)).toEqual(look);
      expect(envelope.payload.identityColor).toBe(NEIGHBOR_IDENTITY_COLORS.mira);
    }
  });

  it("distinguishes tailored clothes without releasing an occupied native pose", () => {
    const keys = new Set([botAppearanceKey("look3:mira:000h0000000")!]);
    const mira = normalizeBotLook(parseBotLook("mira")!);
    expect(isLookTaken({ ...mira, outfit: 20 }, keys)).toBe(true);
    expect(isLookTaken({ ...mira, outfit: 22 }, keys)).toBe(false);
    expect(isLookTaken(mira, keys)).toBe(false);
  });

  it("uses each character's authored default while preserving an explicit clothing choice", () => {
    const xi = normalizeBotLook(parseBotLook("xi")!);
    const mira = normalizeBotLook(parseBotLook("mira")!);
    expect(retargetBotLook(xi, "mira")).toEqual(mira);
    expect(retargetBotLook({ ...xi, outfit: 23, color: 12 }, "mira")).toMatchObject({
      id: "mira",
      outfit: 23,
      color: 12,
    });
  });

  it("reserves only active appearances, ignoring the activity and the Bot being edited", () => {
    const active = makeBot({ avatar: "look1:mira:0000003" });
    const archived = makeBot({
      botId: BotId.make("bot-2"),
      avatar: "ada",
      lifecycle: "archived",
      isMain: false,
    });
    const deleted = makeBot({
      botId: BotId.make("bot-3"),
      avatar: "finn",
      lifecycle: "deleted",
      deletionBarrierAt: active.createdAt,
      isMain: false,
    });
    const uploaded = makeBot({
      botId: BotId.make("bot-4"),
      avatar: "data:image/png;base64,AAA",
      isMain: false,
    });
    const state = {
      ...emptyDomainProjectionState,
      bots: Object.fromEntries(
        [active, archived, deleted, uploaded].map((bot) => [bot.botId, bot]),
      ),
    };
    const taken = occupiedBotLooks(state);
    const mira = normalizeBotLook(parseBotLook("mira")!);
    expect(taken).toEqual(new Set(["mira"]));
    expect(isLookTaken({ ...mira, habit: 1 }, taken)).toBe(true);
    for (const variant of [
      { hair: 1 },
      { hairColor: 1 },
      { skin: 1 },
      { outfit: 20 },
      { color: 5 },
      { accessories: 1 },
    ]) {
      expect(isLookTaken({ ...mira, ...variant }, taken)).toBe(false);
    }
    expect(occupiedBotLooks(state, active.botId).size).toBe(0);
  });

  it("builds makeCreateBotEnvelope payloads for unready Bots (defaultModel: null) and ready Bots", () => {
    expect(NEIGHBOR_IDENTITY_COLORS.mira).toBe("sage");
    expect(
      resolveOnboardingIdentityColor({
        kind: "upload",
        fileName: "custom.png",
        dataUrl: "data:image/png;base64,AAA",
      }),
    ).toBe("sage");
    expect(
      resolveOnboardingAvatarValue({
        kind: "upload",
        fileName: "custom.png",
        dataUrl: "data:image/png;base64,AAA",
      }),
    ).toBe("data:image/png;base64,AAA");

    const unreadyEnvelope = buildOnboardingCreateBotEnvelope({
      requestId: "req-unready",
      name: "  Mira  ",
      portrait: { kind: "neighbor", id: "mira" },
      defaultModel: null,
    });

    expect(unreadyEnvelope.command).toBe(CreateBotCommand);
    expect(unreadyEnvelope.payload).toEqual({
      name: "Mira",
      avatar: "mira",
      identityColor: "sage",
      defaultModel: null,
    });
    expect("personaSeed" in unreadyEnvelope.payload).toBe(false);

    const readyEnvelope = buildOnboardingCreateBotEnvelope({
      requestId: "req-ready",
      name: "Ren",
      portrait: { kind: "neighbor", id: "ren" },
      defaultModel: {
        instanceId: PI_INSTANCE,
        model: "anthropic/claude-sonnet",
        effort: "medium",
      },
    });

    expect(readyEnvelope.payload).toEqual({
      name: "Ren",
      avatar: "ren",
      identityColor: NEIGHBOR_IDENTITY_COLORS.ren,
      defaultModel: {
        instanceId: PI_INSTANCE,
        model: "anthropic/claude-sonnet",
        effort: "medium",
      },
    });
  });

  it("resolves CommandReceipt outcomes strictly without optimistic success on receipt errors", () => {
    const bot = makeBot();
    const successReceipt = decodeCreateBotReceipt({
      requestId: RequestId.make("req-ok"),
      receiptId: ReceiptId.make("rcpt-ok"),
      command: "bot.create",
      outcome: {
        kind: "success",
        value: {
          bot,
          mainConversation: {
            conversationId: ConversationId.make("conv-main"),
            kind: "main",
            botId: bot.botId,
            version: EntityVersion.make(1),
            createdAt: T0,
            updatedAt: T0,
          },
          personaSeedRevision: null,
        },
      },
      createdAt: T0,
    });
    expect(resolveOnboardingCreateReceipt(successReceipt)).toEqual({
      ok: true,
      botId: bot.botId,
      conversationId: ConversationId.make("conv-main"),
    });

    const errorReceipt = decodeCreateBotReceipt({
      requestId: RequestId.make("req-err"),
      receiptId: ReceiptId.make("rcpt-err"),
      command: "bot.create",
      outcome: {
        kind: "error",
        error: { _tag: "PersonaDocumentTooLargeError", byteLength: 99_999, maxBytes: 32_768 },
      },
      createdAt: T0,
    });
    expect(resolveOnboardingCreateReceipt(errorReceipt)).toEqual({
      ok: false,
      errorCode: "PersonaDocumentTooLargeError",
    });
  });
});

describe("OnboardingFlow rendering", () => {
  it("offers backup recovery before selecting a model without interrupting Bot creation", () => {
    expect(render(<OnboardingFlow onRestoreBackup={vi.fn()} />)).toContain("Restore from backup");
    expect(render(<OnboardingFlow defaultStep="create" onRestoreBackup={vi.fn()} />)).not.toContain(
      "Restore from backup",
    );
  });

  it("keeps archived Bot recovery separate from creating a Bot on both steps", () => {
    for (const step of ["model", "create"] as const) {
      const firstWorkspace = render(<OnboardingFlow defaultStep={step} />);
      expect(firstWorkspace).not.toContain("View archived Bots");
      const hasArchives = render(
        <OnboardingFlow defaultStep={step} onViewArchivedBots={vi.fn()} />,
      );
      expect(hasArchives).toContain("View archived Bots");
      expect(hasArchives).toContain(step === "model" ? "Connect a model" : "Create your first Bot");
    }
  });

  it("renders calm loading and error states without leaking marketing fluff or native tooltips", () => {
    const loadingHtml = render(<OnboardingFlow status="loading" />);
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain('data-slot="exodus-wordmark"');
    expect(loadingHtml).toContain("Preparing your study…");

    const errorHtml = render(
      <OnboardingFlow status="error" errorMessage="Daemon offline" onRetry={vi.fn()} />,
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("Daemon offline");
    expect(errorHtml).toContain(">Retry</button>");
    expect(errorHtml).not.toContain(" title=");
  });

  it("offers Provider Settings and unready Bot continuation on Step 1 when no model is ready", () => {
    const html = render(
      <OnboardingFlow
        models={[makePiProvider({ auth: { status: "unauthenticated" }, models: [] })]}
        onOpenProviderSettings={vi.fn()}
        onRefreshProviders={vi.fn()}
      />,
    );

    expect(html).toContain('data-step="model"');
    expect(html).toContain('data-model-catalog-status="empty"');
    expect(html).toContain('data-variant="half-body"');
    expect(html).toContain("Connect a model");
    expect(html).toContain("Needs sign-in");
    expect(html).toContain("Provider settings");
    expect(html).toContain("Recheck providers");
    expect(html).toContain("Create Bot without model (configure later)");
    expect(html).not.toContain("rounded-[2rem]");
    expect(html).not.toContain(" title=");
  });

  it("distinguishes checking, failed, confirmed empty, and ready initial model checks while preserving skip", () => {
    const bootPlaceholder = makePiProvider({
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      models: [],
      message: "Checking Pi CLI availability...",
    });
    expect(isProviderAwaitingInitialCheck(bootPlaceholder)).toBe(true);
    expect(isProviderDiscoveryFailed(bootPlaceholder)).toBe(false);

    const checkingHtml = render(
      <OnboardingFlow
        models={[bootPlaceholder]}
        onOpenProviderSettings={vi.fn()}
        onRefreshProviders={vi.fn()}
      />,
    );
    expect(checkingHtml).toContain('data-model-catalog-status="checking"');
    expect(checkingHtml).toContain("Checking model availability…");
    expect(checkingHtml).not.toContain("Connect a provider to choose a model for your Bot.");
    expect(checkingHtml).not.toContain("You’re signed in, but no models were discovered.");
    expect(checkingHtml).toContain("Create Bot without model (configure later)");

    const discoveryFailed = makePiProvider({
      status: "ready",
      auth: { status: "unknown" },
      models: [],
      message: "Pi discovery timed out.",
    });
    expect(isProviderDiscoveryFailed(discoveryFailed)).toBe(true);
    expect(
      resolveOnboardingModelCatalogState({
        readyModelCount: 0,
        providers: deriveOnboardingModelsFromProviders([discoveryFailed]).providers,
      }),
    ).toEqual({ status: "failed", error: "Pi discovery timed out." });

    const failedHtml = render(
      <OnboardingFlow
        models={[discoveryFailed]}
        onOpenProviderSettings={vi.fn()}
        onRefreshProviders={vi.fn()}
      />,
    );
    expect(failedHtml).toContain('data-model-catalog-status="failed"');
    expect(failedHtml).toContain('role="alert"');
    expect(failedHtml).toContain("Pi discovery timed out.");
    expect(failedHtml).not.toContain("Connect a provider to choose a model for your Bot.");
    expect(failedHtml).toContain("Create Bot without model (configure later)");
    expect(failedHtml).toContain("Recheck providers");
  });

  it("shows ready Pi models on Step 1 and lets user proceed directly to Step 2", () => {
    const html = render(
      <OnboardingFlow models={[makePiProvider()]} onOpenProviderSettings={vi.fn()} />,
    );

    expect(html).toContain('data-model-catalog-status="ready"');
    expect(html).toContain("1 model ready");
    expect(html).toContain("Claude Sonnet");
    expect(html).toContain("Continue");
    expect(html).not.toContain("Create Bot without model (configure later)");
  });

  it("renders Step 2 with NeighborAvatar half-body, 12 headshot pickers, upload, unready notice, and no preset persona input", () => {
    const noModelHtml = render(<OnboardingFlow defaultStep="create" models={[]} />);

    expect(noModelHtml).toContain('data-step="create"');
    expect(noModelHtml).toContain('data-unready-bot="true"');
    expect(noModelHtml).toContain('data-variant="half-body"');
    expect(noModelHtml.match(/aria-label="[^"]+ portrait"/gu)).toHaveLength(10);
    expect(noModelHtml).toContain("Upload portrait");
    expect(noModelHtml).toContain("No default model (unready)");
    expect(noModelHtml).toContain("This Bot will be created as unready until you connect a model.");
    expect(noModelHtml).not.toContain("Persona seed");
    expect(noModelHtml).not.toContain("Initial persona");
    expect(noModelHtml).not.toContain("<textarea");
    expect(noModelHtml).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);

    const readyModelHtml = render(
      <OnboardingFlow defaultStep="create" models={[makePiProvider()]} />,
    );
    expect(readyModelHtml).toContain('data-unready-bot="false"');
    expect(readyModelHtml).toContain("Claude Sonnet");
    expect(readyModelHtml).not.toContain(
      "This Bot will be created as unready until you connect a model.",
    );
  });

  it("respects selectIsOnboardingRequired across pure OnboardingFlow and ConnectedOnboardingFlow", () => {
    mockedState.environmentId = EnvironmentId.make("env-local");
    mockedState.projectionStatus = "ready";
    mockedState.projectionState = emptyDomainProjectionState;
    mockedState.projectionError = null;
    mockedState.providers = null;

    const pendingCatalogHtml = render(<ConnectedOnboardingFlow />);
    expect(pendingCatalogHtml).toContain('data-model-catalog-status="checking"');
    expect(pendingCatalogHtml).toContain("Checking model availability…");
    expect(pendingCatalogHtml).not.toContain("Connect a provider to choose a model for your Bot.");
    expect(pendingCatalogHtml).toContain("Create Bot without model (configure later)");

    mockedState.providers = [makePiProvider()];

    const emptyStateHtml = render(<ConnectedOnboardingFlow />);
    expect(emptyStateHtml).toContain('data-slot="onboarding-flow"');
    expect(emptyStateHtml).toContain('data-model-catalog-status="ready"');
    expect(emptyStateHtml).toContain("Connect a model");

    const activeBot = makeBot();
    const stateWithBot = {
      ...emptyDomainProjectionState,
      bots: { [activeBot.botId]: activeBot },
    };

    expect(render(<OnboardingFlow domainState={stateWithBot} />)).toBe("");

    mockedState.projectionState = stateWithBot;
    expect(render(<ConnectedOnboardingFlow />)).toBe("");

    mockedState.projectionStatus = "loading";
    expect(render(<ConnectedOnboardingFlow />)).toContain('data-status="loading"');
  });
});
