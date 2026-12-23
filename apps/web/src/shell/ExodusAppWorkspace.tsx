import { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import * as Schema from "effect/Schema";
import { lazy, Suspense, useState } from "react";

import { createForkAnchorL1Registration } from "~/domains/conversation/fork/connected/ConnectedForkAnchorCard";
import {
  registerConversationRestartSummaryL1Card,
  registerDefaultRichContent,
} from "~/domains/conversation/rich-content/registerDefaultRichContent";
import {
  type RichContentRegistry,
  defaultRichContentRegistry,
} from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { registerAutomationReportL1Card } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { isMobilePlatform } from "~/platform/platformBridge";
import { ActivityColumnContext, createActivityColumn } from "~/space/layout/activityColumn";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";
import { defaultSpaceStore } from "~/space/spaceStore";
import { DesktopWindowShell, readDesktopWindowMode } from "./DesktopWindowShell";
import { ExodusWorkspaceSession } from "./ExodusWorkspaceSession";
import { registerDefaultShellViewLoaders } from "./workspace/shellViewLoaders";
import { WorkspaceBotBatchResultCard } from "./workspace/WorkspaceCreationDialogs";
import { resolveDefaultBotConversationId } from "./workspace/workspaceViewPool";

export { resolveDefaultBotConversationId };

const isTimelineBotBatchResultCard = Schema.is(TimelineBotBatchResultCard);

const LazyMobileAppWorkspace = lazy(() =>
  import("~/mobile/MobileAppWorkspace").then((mod) => ({ default: mod.MobileAppWorkspace })),
);

export function registerDefaultL1RichCards(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  if (registry.getL1Card("bot_batch_create_result") === undefined) {
    registry.registerL1Card({
      kind: "bot_batch_create_result",
      validate: isTimelineBotBatchResultCard,
      render: ({ card, context }) => (
        <WorkspaceBotBatchResultCard card={card} environmentId={context.environmentId ?? null} />
      ),
    });
  }
  registerConversationRestartSummaryL1Card(registry);
  if (registry.getL1Card("fork_cut_point") === undefined) {
    registry.registerL1Card(createForkAnchorL1Registration());
  }
  return registerAutomationReportL1Card(registry);
}

export function registerDefaultExodusWorkspaceResources(
  spaceStore = defaultSpaceStore,
  richContentRegistry: RichContentRegistry = defaultRichContentRegistry,
): void {
  registerDefaultShellViewLoaders();
  registerExodusViewManifests(spaceStore);
  registerDefaultRichContent(richContentRegistry);
  registerDefaultL1RichCards(richContentRegistry);
}

registerDefaultExodusWorkspaceResources();

function DesktopAppWorkspace() {
  const [column] = useState(createActivityColumn);
  const search = typeof window === "undefined" ? "" : window.location.search;
  const mode = readDesktopWindowMode(search);
  if (mode.kind === "popout" || mode.kind === "quick-composer") {
    return <DesktopWindowShell mode={mode} />;
  }
  return (
    <ActivityColumnContext value={column}>
      <ExodusWorkspaceSession spaceId={mode.kind === "space" ? mode.spaceId : null} />
    </ActivityColumnContext>
  );
}

export function ExodusAppWorkspace() {
  if (isMobilePlatform()) {
    return (
      <Suspense fallback={null}>
        <LazyMobileAppWorkspace />
      </Suspense>
    );
  }
  return <DesktopAppWorkspace />;
}
