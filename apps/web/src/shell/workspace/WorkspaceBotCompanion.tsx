import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { lazy, useEffect, useEffectEvent, useState, type ComponentProps } from "react";

import type { CompanionPersonaSummary } from "~/domains/relations/companion/companionTypes";
import type { useQuietThreadProjection } from "~/state/entities";
import { exodusStreams } from "~/state/exodus";
import { useAtomCommand } from "~/state/use-atom-command";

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
      : readPersona(
          { environmentId, input: { selector: { kind: "self_agreement", botId } } },
          { signal },
        ),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads the Bot's current self-agreement persona once per companion mount
  useEffect(() => {
    const controller = new AbortController();
    void loadPersona(controller.signal)?.then((result) => {
      if (controller.signal.aborted || result._tag !== "Success" || !("content" in result.value)) {
        return;
      }
      const summary = result.value.content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith("#"));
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
