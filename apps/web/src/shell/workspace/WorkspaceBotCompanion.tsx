import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { lazy, type ComponentProps } from "react";

import type { useQuietThreadProjection } from "~/environments/entities";

const BotCompanionView = lazy(() =>
  import("~/domains/relations/companion/BotCompanionView").then((module) => ({
    default: module.BotCompanionView,
  })),
);

type BotCompanionProps = ComponentProps<typeof BotCompanionView>;
type ThreadProjection = NonNullable<ReturnType<typeof useQuietThreadProjection>>["projection"];

export function WorkspaceBotCompanion({
  botId,
  environmentId,
  projection,
  ...props
}: Omit<BotCompanionProps, "botId" | "environmentId" | "contextUsage"> & {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly projection: ThreadProjection | undefined;
}) {
  const activeProviderId = projection?.thread.activeProviderThreadId;
  const usage = projection?.providerThreads.find(({ id }) => id === activeProviderId)?.contextUsage;
  const contextUsage = usage
    ? { usedTokens: usage.usedTokens, limitTokens: usage.maxTokens ?? null }
    : null;

  return (
    <BotCompanionView
      {...props}
      botId={botId}
      environmentId={environmentId}
      contextUsage={contextUsage}
    />
  );
}
