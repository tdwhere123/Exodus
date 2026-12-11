import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { lazy, useEffect, useEffectEvent, useState, type ComponentProps } from "react";

import type { CompanionPersonaSummary } from "~/domains/relations/companion/companionTypes";
import type { useQuietThreadProjection } from "~/environments/entities";
import { exodusStreams } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";

const BotCompanionView = lazy(() =>
  import("~/domains/relations/companion/BotCompanionView").then((module) => ({
    default: module.BotCompanionView,
  })),
);

type BotCompanionProps = ComponentProps<typeof BotCompanionView>;
type ThreadProjection = NonNullable<ReturnType<typeof useQuietThreadProjection>>["projection"];

function firstSummaryLine(content: string | undefined): string | undefined {
  return content
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));
}

export function WorkspaceBotCompanion({
  botId,
  environmentId,
  projection,
  ...props
}: Omit<BotCompanionProps, "botId" | "environmentId" | "personaSummary" | "contextUsage"> & {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly projection: ThreadProjection | undefined;
}) {
  const [personaSummary, setPersonaSummary] = useState<CompanionPersonaSummary | null>(null);
  const readPersona = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });
  const loadPersona = useEffectEvent((signal: AbortSignal) =>
    environmentId === null
      ? undefined
      : readPersona({ environmentId, input: { botId } }, { signal }),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads the Bot's current persona summary once per companion mount
  useEffect(() => {
    const controller = new AbortController();
    void loadPersona(controller.signal)?.then((result) => {
      if (controller.signal.aborted || result._tag !== "Success") {
        return;
      }
      const summary =
        "selfHabits" in result.value
          ? (firstSummaryLine(result.value.selfHabits.content) ??
            firstSummaryLine(result.value.selfAgreement.content))
          : firstSummaryLine(result.value.content);
      if (summary) setPersonaSummary({ summary });
    });
    return () => controller.abort();
  }, []);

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
      personaSummary={personaSummary}
      contextUsage={contextUsage}
    />
  );
}
