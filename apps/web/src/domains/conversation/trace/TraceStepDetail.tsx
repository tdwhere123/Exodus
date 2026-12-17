import { useConversationClock } from "../history/useConversationClock";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { turnItemOutputText } from "@exodus/client-runtime/execution/work-log";
import { createEnvironmentRpcQueryAtomFamily } from "@exodus/client-runtime/transport/rpc";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import { T, useGT, useMessages } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { ActivityShimmer, ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { InlineButton } from "~/ui/primitives/button";

import { formatToolArguments } from "./traceRichStepMapping";
import { mapHistoryTrace } from "./historyTraceMapping";
import type { HistoryTraceCitation, ToolTraceStep } from "./traceTypes";

const toolDetail = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "conversation-trace:turn-item",
  tag: ORCHESTRATION_V2_WS_METHODS.getTurnItem,
  staleTimeMs: 60_000,
  idleTtlMs: 60_000,
});

function HistoryCitations({
  citations,
  onOpen,
}: {
  readonly citations: readonly HistoryTraceCitation[];
  readonly onOpen: ToolTraceStep["onOpenHistoryLink"];
}) {
  const { locale, hourCycle } = useConversationClock();
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle,
  });
  return (
    <ul data-slot="tool-trace-citations">
      {citations.map((citation) => {
        const content = (
          <>
            <span data-slot="tool-trace-citation-meta">
              <span>{citation.conversationTitle}</span>
              {Number.isFinite(Date.parse(citation.createdAt)) && (
                <time dateTime={citation.createdAt}>
                  {date.format(new Date(citation.createdAt))}
                </time>
              )}
            </span>
            {citation.excerpt && (
              <span data-slot="tool-trace-citation-excerpt">{citation.excerpt}</span>
            )}
          </>
        );
        return (
          <li key={citation.href}>
            {onOpen ? (
              <button
                type="button"
                data-slot="tool-trace-citation"
                onClick={() => onOpen(citation.link)}
              >
                {content}
              </button>
            ) : (
              <div data-slot="tool-trace-citation">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function TraceStepDetail({ step }: { readonly step: ToolTraceStep }) {
  const gt = useGT();
  const { historyCitations } = step;
  return (
    <>
      {(step.call?.qualifiedName || step.durationLabel) && (
        <p data-slot="tool-trace-detail-text">
          {[step.call?.qualifiedName, step.durationLabel].filter(Boolean).join(" · ")}
        </p>
      )}
      {step.detail && <p data-slot="tool-trace-detail-text">{step.detail}</p>}
      {step.kind === "command" ? (
        <p data-slot="tool-trace-detail-text">
          {gt("Command launch directory")} ·{" "}
          {step.executionLocation ? (
            <bdi>
              {step.executionLocation.host} · {step.executionLocation.cwd}
            </bdi>
          ) : (
            gt("Unknown")
          )}
        </p>
      ) : null}
      {step.status === "done" && historyCitations !== undefined ? (
        historyCitations.length > 0 ? (
          <HistoryCitations citations={historyCitations} onOpen={step.onOpenHistoryLink} />
        ) : (
          <p data-slot="tool-trace-detail-text">
            <T>No matching history entries.</T>
          </p>
        )
      ) : (step.status === "error" || historyCitations === undefined) &&
        step.monoOutput !== undefined ? (
        <pre data-slot="tool-trace-detail-output">
          <code>{step.monoOutput}</code>
        </pre>
      ) : null}
    </>
  );
}

export function FetchedTraceStepDetail({
  step,
  environmentId,
  request,
}: {
  readonly step: ToolTraceStep;
  readonly environmentId: EnvironmentId;
  readonly request: NonNullable<ToolTraceStep["detailRequest"]>;
}) {
  const resolve = useMessages();
  const atom = toolDetail({ environmentId, input: request });
  const detail = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  const item = detail._tag === "Success" ? detail.value.item : null;
  if (item?.type === "dynamic_tool" || item?.type === "command_execution") {
    const history =
      item.type === "dynamic_tool"
        ? mapHistoryTrace(resolveExodusMcpToolId(item.toolName), item, resolve)
        : undefined;
    const args =
      item.type === "dynamic_tool"
        ? (history?.detail ?? formatToolArguments(item.input))
        : item.input;
    const output = turnItemOutputText(item);
    return (
      <TraceStepDetail
        step={{
          ...step,
          ...(args ? { detail: args } : {}),
          historyCitations: history?.citations ?? undefined,
          ...(output === null ? {} : { monoOutput: output }),
        }}
      />
    );
  }
  return (
    <>
      <TraceStepDetail step={step} />
      {detail.waiting || detail._tag === "Initial" ? (
        <span data-slot="tool-trace-detail-loading" role="status">
          <ThinkingDots />
          <ActivityShimmer active>
            <T>Loading tool details…</T>
          </ActivityShimmer>
        </span>
      ) : (
        <div>
          <p role="status">
            <T>Unable to load tool details.</T>
          </p>
          <InlineButton onClick={retry}>
            <T>Retry</T>
          </InlineButton>
        </div>
      )}
    </>
  );
}
