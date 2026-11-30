// @effect-diagnostics nodeBuiltinImport:off - verifies cutover boundaries and file line budgets on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  type RichViewActionEnvelope,
  RichComponentId,
  RichViewId,
} from "@exodus/contracts/content";
import {
  ConversationId,
  EntityVersion,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import type { InteractionTarget } from "~/domains/interaction/target/interactionTargetTypes";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore } from "~/space/spaceStore";
import type { ExodusProjectionStatus } from "~/state/exodus";

const mocked = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  domainProjection: null as ExodusProjectionStatus<typeof emptyDomainProjectionState> | null,
  observationProjection: null as ExodusProjectionStatus<
    typeof emptyObservationProjectionState
  > | null,
  activeTarget: null as InteractionTarget | null,
  refreshProviders: vi.fn(async () => ({ _tag: "Right" as const })),
}));

vi.mock("~/state/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/environments")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => mocked.environmentId,
  };
});

vi.mock("~/state/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/exodus")>();
  return {
    ...actual,
    useExodusDomainProjection: () =>
      mocked.domainProjection ?? {
        status: "idle" as const,
        state: emptyDomainProjectionState,
        error: null,
      },
    useExodusObservationProjection: () =>
      mocked.observationProjection ?? {
        status: "idle" as const,
        state: emptyObservationProjectionState,
        error: null,
      },
  };
});

vi.mock("~/domains/interaction/target/useInteractionTarget", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/interaction/target/useInteractionTarget")>();
  return {
    ...actual,
    useActiveInteractionTarget: () => mocked.activeTarget,
  };
});

vi.mock("~/state/use-atom-command", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/use-atom-command")>();
  return {
    ...actual,
    useAtomCommand: () => mocked.refreshProviders,
  };
});

vi.mock("~/state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/server")>();
  const emptyProvidersAtom = Atom.make(actual.EMPTY_SERVER_PROVIDERS);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: () => emptyProvidersAtom,
    },
  };
});

import {
  ExodusAppWorkspace,
  registerDefaultExodusWorkspaceResources,
  registerDefaultL1RichCards,
} from "~/shell/ExodusAppWorkspace";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <AppAtomRegistryProvider>{node}</AppAtomRegistryProvider>
    </GTProvider>,
  );
}

describe("ExodusAppWorkspace default shell cutover", () => {
  it("registers all 6 L2 rich components and 3 L1 cards idempotently", () => {
    const registry = createRichContentRegistry({ l3: null });

    registerDefaultRichContent(registry);
    registerDefaultL1RichCards(registry);

    const expectedL2 = [
      "table",
      "metric_compare",
      "excerpt",
      "artifact_preview",
      "choice_checklist",
      "form",
    ] as const;
    for (const kind of expectedL2) {
      expect(registry.getL2Component(kind)).toBeDefined();
    }

    const expectedL1 = ["bot_batch_create_result", "fork_cut_point", "automation_report"] as const;
    for (const kind of expectedL1) {
      expect(registry.getL1Card(kind)).toBeDefined();
    }

    const tableBefore = registry.getL2Component("table");
    const l1Before = registry.getL1Card("fork_cut_point");
    registerDefaultRichContent(registry);
    registerDefaultL1RichCards(registry);

    expect(registry.getL2Component("table")).toBe(tableBefore);
    expect(registry.getL1Card("fork_cut_point")).toBe(l1Before);
  });

  it("adapts L2 display and interactive actions to context.dispatchAction", () => {
    const registry = createRichContentRegistry({ l3: null });
    registerDefaultRichContent(registry);

    const dispatched: Array<RichViewActionEnvelope> = [];
    const formReg = registry.getL2Component("form");
    expect(formReg?.interactionChannel).toBe("server");
    expect(registry.getL2Component("table")?.interactionChannel).toBe("local");

    const viewId = RichViewId.make("view-1");
    const html = renderEn(
      registry.getL2Component("metric_compare")!.render({
        component: {
          kind: "metric_compare",
          componentId: RichComponentId.make("metric-1"),
          title: "Latency",
          items: [{ label: "P95", value: "120 ms", delta: "-15%", trend: "down" }],
        },
        context: {
          view: {
            viewId,
            author: { kind: "system", originBindingId: null },
            conversationId: ConversationId.make("conv-1"),
            roomId: null,
            workItemId: null,
            projectId: ProjectId.make("proj-1"),
            sourceVersion: EntityVersion.make(1),
            title: "Metrics",
            components: [],
            referencedSources: [],
            status: "active",
            createdAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            updatedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
            deletedAt: null,
          },
          localState: { collapsed: false, zoomLevel: 1, table: null },
          activeArtifactPreview: null,
          dispatchAction: (envelope) => {
            dispatched.push(envelope);
          },
        },
      }),
    );
    expect(html).toContain("P95");
    expect(dispatched).toHaveLength(0);
  });

  it("registers all 16 view manifests and renders ExodusShell cleanly", () => {
    mocked.environmentId = null;
    mocked.domainProjection = null;
    mocked.observationProjection = null;
    mocked.activeTarget = null;

    const spaceStore = createSpaceStore({ storage: null });
    const richRegistry = createRichContentRegistry({ l3: null });
    registerDefaultExodusWorkspaceResources(spaceStore, richRegistry);

    for (const manifest of EXODUS_VIEW_MANIFESTS) {
      expect(spaceStore.registry.get(manifest.kind)).toBeDefined();
    }

    const html = renderEn(<ExodusAppWorkspace />);
    expect(html).toContain('data-testid="exodus-shell"');
    expect(html).toContain('data-exodus-theme="ember"');
  });

  it("renders ConnectedOnboardingFlow inside ExodusShell when onboarding is required", () => {
    mocked.environmentId = EnvironmentId.make("env-1");
    mocked.domainProjection = {
      status: "ready",
      state: emptyDomainProjectionState,
      error: null,
    };
    mocked.observationProjection = {
      status: "ready",
      state: emptyObservationProjectionState,
      error: null,
    };
    mocked.activeTarget = null;

    const html = renderEn(<ExodusAppWorkspace />);
    expect(html).toContain('data-testid="exodus-shell"');
    expect(html).toContain('data-slot="onboarding-title"');
    expect(html).toContain("Connect a model");
  });

  it("keeps slice files under 500 lines and free of legacy UI/shell imports", () => {
    const repoWebSrc = NodePath.resolve(import.meta.dirname, "../../src");
    const files = [
      "domains/conversation/rich-content/registerDefaultRichContent.ts",
      "shell/ExodusAppWorkspace.tsx",
      "routes/index.tsx",
      "routes/__root.tsx",
    ] as const;

    for (const rel of files) {
      const content = NodeFS.readFileSync(NodePath.join(repoWebSrc, rel), "utf8");
      const lines = content.split(/\r?\n/);
      expect(lines.length).toBeLessThan(500);
      expect(content).not.toMatch(/useMemo|useCallback/);
      if (rel !== "routes/__root.tsx") {
        expect(content).not.toContain("~/components/");
      }
    }

    const richContentSource = NodeFS.readFileSync(
      NodePath.join(repoWebSrc, "domains/conversation/rich-content/registerDefaultRichContent.ts"),
      "utf8",
    );
    expect(richContentSource).not.toContain("~/domains/");

    const rootSource = NodeFS.readFileSync(NodePath.join(repoWebSrc, "routes/__root.tsx"), "utf8");
    expect(rootSource).not.toContain("components/ui");
    expect(rootSource).not.toContain("lucide-react");
    expect(rootSource).not.toContain("AppSidebarLayout");
    expect(rootSource).not.toContain("CommandPalette");
    expect(rootSource).not.toContain("FirstRunGate");
    expect(rootSource).not.toContain("ThemeEditorHost");
    expect(rootSource).not.toContain("EventRouter");
    expect(rootSource).not.toContain("ReopenClosedViewShortcut");
    expect(rootSource).not.toContain("CustomSnoozeDialogHost");
    expect(rootSource).not.toContain("AddProjectToMachineDialogHost");
    expect(rootSource).not.toContain("DevReplayHost");
  });
});
