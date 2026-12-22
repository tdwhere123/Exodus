import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import { NonNegativeInt, RunId, ThreadId, TurnItemId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { useId, useState, type ContextType, type ReactNode } from "react";
import { formatDuration } from "@exodus/shared/orchestrationTimingCopy";
import { useMessages } from "gt-react";
import { WorkLogButton, WorkLogDetails, WorkLogList } from "~/domains/conversation/rows/WorkLog";
import {
  TurnToolTraceGroup,
  type ProjectedToolTraceGroup,
} from "~/domains/conversation/trace/TurnToolTraceGroup";
import {
  TraceStepDetail,
  type ToolTraceStep,
} from "~/domains/conversation/trace/ConversationToolTrace";
import { WorkerDelegationStack } from "~/domains/work/worker/WorkerDelegationStack";
import { Brain, CaretRight, FileText, Hammer, MagnifyingGlass, PaperPlaneTilt } from "~/ui/icons";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { pick } from "../../specimen/i18n/localizedCopy";
import { useLabClockValue } from "../labClock";
import { workerTool, type WorkContext } from "./WorkReplay";

type Work = NonNullable<ContextType<typeof WorkContext>>;
const file = "My Clippings.txt";
const pattern = "*Clippings.txt";

// Replay the same turn items through the shipping argument, output and timing projection.
function readingTurn({ starts, locale, phase, workers }: Work) {
  const items: ExecutionTurnItem[] = [];
  function event(id: string, start: number, end: number) {
    const done = phase >= end;
    const startedAt = DateTime.makeUnsafe(starts[start]!);
    const completedAt = done ? DateTime.makeUnsafe(starts[end]!) : null;
    return {
      id: TurnItemId.make(id),
      runId: RunId.make("lab:reading"),
      threadId: ThreadId.make("lab:thread"),
      ordinal: NonNegativeInt.make(items.length),
      startedAt,
      completedAt,
      updatedAt: completedAt ?? startedAt,
      status: done ? ("completed" as const) : ("running" as const),
      title: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
    };
  }
  items.push({
    ...event("plan", 0, 1),
    type: "reasoning",
    streaming: phase === 0,
    title: pick({ zh: "思考摘要", en: "Approach" }, locale),
    text: pick(
      {
        zh: "先从最近读完的三本书入手，按主题安排四周的阅读回顾。",
        en: "Use three recent books to plan four weeks of reviews by theme.",
      },
      locale,
    ),
  });
  if (phase >= 1)
    items.push({
      ...event("find", 1, 2),
      type: "dynamic_tool",
      toolName: "find",
      input: { pattern },
      ...(phase >= 2 && { output: file }),
    });
  if (phase >= 2)
    items.push({
      ...event("read", 2, 3),
      type: "dynamic_tool",
      toolName: "read",
      input: { path: file },
      ...(phase >= 3 && {
        output: pick(
          {
            zh: "《瓦尔登湖》　8 条\n《夜晚的潜水艇》　6 条\n《设计中的设计》　4 条",
            en: "Walden　8\nThe Submarine at Night　6\nDesigning Design　4",
          },
          locale,
        ),
      }),
    });
  for (const worker of workers) {
    items.push({
      // Dispatch is acknowledged here. The worker can still run or wait for approval.
      ...event(worker.id, 3, 3),
      type: "dynamic_tool",
      toolName: workerTool,
      input: { title: worker.title, goal: worker.brief },
    });
  }
  return items;
}

type ActivityProps = {
  icon: ReactNode;
  label: ReactNode;
  target?: string;
  result?: string;
  running?: boolean;
  pending?: boolean;
} & ({ onOpen: () => void; children?: never } | { children: ReactNode; onOpen?: never });

function ActivityRow({
  icon,
  label,
  target,
  result,
  running,
  pending,
  children,
  onOpen,
}: ActivityProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div data-work-row="" data-running={running || undefined} data-pending={pending || undefined}>
      <WorkLogButton
        data-work-step=""
        aria-haspopup={onOpen ? "dialog" : undefined}
        aria-expanded={onOpen ? undefined : open}
        aria-controls={onOpen ? undefined : id}
        onClick={onOpen ?? (() => setOpen(!open))}
        icon={icon}
        label={
          <span data-work-fields="">
            <span>{label}</span>
            <span>{target}</span>
            <span>{result}</span>
          </span>
        }
        trailing={<CaretRight size={11} aria-hidden="true" />}
      />
      {!onOpen && (
        <RevealDisclosure id={id} open={open}>
          <WorkLogDetails>
            <div data-work-output="">{children}</div>
          </WorkLogDetails>
        </RevealDisclosure>
      )}
    </div>
  );
}

function ToolRow({ work, step, tool }: { work: Work; step: ToolTraceStep; tool: string | null }) {
  const { locale } = work;
  if (tool === workerTool) {
    const worker = work.workers.find((w) => w.id === step.id)!;
    const running = worker.status === "running";
    const pending = worker.status === "waiting_approval";
    const result = pending
      ? pick({ zh: "待确认", en: "Review" }, locale)
      : running
        ? pick({ zh: "进行中", en: "Running" }, locale)
        : worker.id === "notes"
          ? worker.done
          : pick({ zh: "已完成", en: "Done" }, locale);
    return (
      <ActivityRow
        icon={
          <WorkerAvatar
            model={worker.model}
            running={running}
            responsibleBotName="Mira"
            ariaLabel={pick({ zh: "助手", en: "Worker" }, locale)}
          />
        }
        label={pick({ zh: "派发", en: "Assign" }, locale)}
        target={worker.title}
        result={result}
        running={running}
        pending={pending}
        onOpen={() => work.open(worker.id)}
      />
    );
  }
  const Icon = tool === "read" ? FileText : tool ? MagnifyingGlass : Brain;
  const result =
    step.status === "running"
      ? pick({ zh: "进行中", en: "Running" }, locale)
      : tool === "read"
        ? pick({ zh: "18 条标注", en: "18 highlights" }, locale)
        : tool === "find"
          ? pick({ zh: "1 个文件", en: "1 file" }, locale)
          : "";
  return (
    <ActivityRow
      icon={<Icon size={15} aria-hidden="true" />}
      label={tool ? <code>{tool}</code> : step.label}
      target={tool === "read" ? file : tool ? pattern : ""}
      result={result}
      running={step.status === "running"}
    >
      <TraceStepDetail step={step} />
    </ActivityRow>
  );
}

function WorkerMessage({ work }: { work: Work }) {
  if (!work.message) return null;
  const { recipient, reply } = work.message;
  return (
    <ActivityRow
      icon={<PaperPlaneTilt size={15} aria-hidden="true" />}
      label={reply.botAnswer.botName}
      target={`→ ${recipient.name}`}
      result={pick({ zh: "已回复", en: "Replied" }, work.locale)}
    >
      <p>
        <strong>{recipient.name}</strong>
        {reply.questions[0].question}
      </p>
      <p>
        <strong>{reply.botAnswer.botName}</strong>
        {reply.botAnswer.answer}
      </p>
    </ActivityRow>
  );
}

export function WorkLogPreview({ work }: { work: Work }) {
  return (
    <TurnToolTraceGroup
      items={readingTurn(work)}
      renderTrace={(trace) => <ActivitySummary work={work} trace={trace} />}
    />
  );
}

function ActivitySummary({ work, trace }: { work: Work; trace: ProjectedToolTraceGroup }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { locale, waiting, decision, phase } = work;
  const resolve = useMessages();
  const elapsed = useLabClockValue(
    work.clock,
    (s) => Math.floor(Math.min(s.timeMs, work.replyStart) / 1000) * 1000,
  );
  const tools = trace.items.filter((item) => item.type === "dynamic_tool");
  const count = tools.length;
  const running = tools.find((item) => item.status === "running");
  const reading = running?.toolName === "read";
  const Icon = !count ? Brain : !running ? Hammer : reading ? FileText : MagnifyingGlass;
  const duration = elapsed
    ? formatDuration(elapsed, resolve)
    : pick({ zh: "0 秒", en: "0s" }, locale);
  const calls = pick(
    { zh: `${count} 次工具调用`, en: `${count} tool ${count === 1 ? "call" : "calls"}` },
    locale,
  );
  const status = waiting
    ? pick({ zh: "待确认", en: "Needs review" }, locale)
    : phase === 0
      ? pick({ zh: "思考中", en: "Thinking" }, locale)
      : trace.isStreaming || work.workers.some((w) => w.status === "running")
        ? pick({ zh: "运行中", en: "Running" }, locale)
        : decision === "denied"
          ? pick({ zh: "未写入", en: "Not saved" }, locale)
          : pick({ zh: "已完成", en: "Completed" }, locale);
  const task = running
    ? reading
      ? pick({ zh: "正在读取", en: "Reading" }, locale)
      : pick({ zh: "正在查找", en: "Finding" }, locale)
    : count
      ? calls
      : status;
  return (
    <div data-work-replay="">
      <WorkerDelegationStack
        workers={work.workers.map((worker) => ({
          id: worker.id,
          title: worker.title,
          status: worker.status,
          modelLabel: worker.model,
          dispatchedByName: "Mira",
          responsibleBotName: "Mira",
          onOpenWorker: () => work.open(worker.id),
        }))}
      />
      <WorkLogButton
        data-work-summary=""
        data-running={Boolean(running) || undefined}
        aria-label={`${calls} ${status} ${duration}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        label={
          <>
            {running && (
              <span data-work-duration="">
                {pick({ zh: "已工作", en: "Worked for" }, locale)} {duration}
              </span>
            )}
            <span data-work-line="">
              <Icon size={15} aria-hidden />
              <span>
                {task}
                {running && <strong> {reading ? file : pattern}</strong>}
              </span>
              {count > 0 && (
                <span data-review={waiting || undefined}>{running ? calls : status}</span>
              )}
              {!running && <span data-ex-tabular="">{duration}</span>}
              <CaretRight size={11} aria-hidden />
            </span>
          </>
        }
      />
      <RevealDisclosure open={open} id={id}>
        <WorkLogList>
          {trace.steps.map((step, i) => {
            const item = trace.items[i]!;
            return (
              <ToolRow
                key={step.id}
                work={work}
                step={step}
                tool={item.type === "dynamic_tool" ? item.toolName : null}
              />
            );
          })}
          <WorkerMessage work={work} />
        </WorkLogList>
      </RevealDisclosure>
    </div>
  );
}
