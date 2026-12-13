import { createContext, use, useState, type ReactNode } from "react";
import { CompanionWorkers } from "~/domains/relations/companion/CompanionCard";
import { WorkerReadOnlyView } from "~/domains/work/worker/WorkerReadOnlyView";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { Brain, PencilSimple } from "~/ui/icons";
import { resolveExodusAppearance } from "~/ui/theme";
import { pick } from "../../specimen/i18n/localizedCopy";
import { SPECIMEN_WORKER_MODELS } from "../../specimen/specimenData";
import { useLabClockValue } from "../labClock";
import type { LabRenderContext } from "../labExperiment";
import { buildStreamSchedule, STREAM_SCHEDULES, STREAMING_SCRIPTS } from "./streamingScript";
import "./workReplay.css";

const REPLY_START_MS = 9000;
export const workerTool = "exodus_start_worker";
const starts = [0, 2000, 3800, 5600, 7200, REPLY_START_MS];
function readingSample(reply: string) {
  return { reply, schedule: buildStreamSchedule(reply, 7, REPLY_START_MS) };
}
export const readingSamples = {
  zh: readingSample(`这三本书里，最适合放在一起读的，是《瓦尔登湖》和《设计中的设计》。一本谈生活，一本谈设计，都在问**什么可以省掉**。

第一周，先从这个问题开始。周二挑两段标注，周五给它们各写一句批注。每次留半小时就够了。

第二周读《夜晚的潜水艇》，找一处你舍不得删掉的细节。第三周，把它和前两本放在一起读。第四周，只留一页你还想再读的笔记。`),
  en: readingSample(`Start with **what can be left out**. Walden asks that question about everyday life, and Designing Design asks it about objects.

In week one, choose two highlights on Tuesday. On Friday, add one sentence to each. Give yourself half an hour each time.

In week two, find a detail in The Submarine at Night you would keep. Compare it with your first two books in week three. In week four, keep just one page worth rereading.`),
};
type Decision = "approved" | "denied";

function useScenario({ clock, locale, theme }: LabRenderContext) {
  const phase = useLabClockValue(clock, (s) => starts.findLastIndex((t) => t <= s.timeMs));
  const run = useLabClockValue(clock, (s) => s.runId);
  const [answer, setAnswer] = useState<{ run: number; decision: Decision }>();
  const [selection, select] = useState<{ run: number; id: string }>();
  const decision = answer?.run === run ? answer.decision : undefined;
  const workers = [
    {
      id: "books",
      model: SPECIMEN_WORKER_MODELS.collect,
      name: pick({ zh: "书目助手", en: "Bibliography helper" }, locale),
      title: pick({ zh: "核对书目", en: "Check book titles" }, locale),
      brief: pick(
        { zh: "按书名和章节核对标注的出处。", en: "Match highlights to books and chapters." },
        locale,
      ),
      done: pick({ zh: "18 条标注都找到了出处", en: "Matched all 18 highlights" }, locale),
      status: phase < 5 ? "running" : "completed",
    },
    {
      id: "notes",
      model: SPECIMEN_WORKER_MODELS.notes,
      title: pick({ zh: "导出 Markdown", en: "Export Markdown" }, locale),
      brief: pick(
        {
          zh: "把标注按书名分组，整理到一份 Markdown 笔记里。",
          en: "Group the highlights by book in a Markdown note.",
        },
        locale,
      ),
      done:
        decision === "denied"
          ? pick({ zh: "已取消写入", en: "Write declined" }, locale)
          : pick({ zh: "已导出笔记", en: "Exported notes" }, locale),
      status:
        phase < 4
          ? "running"
          : !decision
            ? "waiting_approval"
            : decision === "approved"
              ? "completed"
              : "cancelled",
    },
  ] as const;
  const recipient = workers[0];
  const reply =
    phase >= 4
      ? ({
          id: "source-order",
          kind: "detail_question",
          questions: [
            {
              id: "order",
              header: "",
              options: [],
              question: pick(
                {
                  zh: "同一本书的标注按日期排，还是按章节排？",
                  en: "Should I order highlights by date or by chapter?",
                },
                locale,
              ),
            },
          ],
          status: "bot_answered",
          botAnswer: {
            botName: "Mira",
            answer: pick(
              {
                zh: "按章节排，保留每条标注的原始页码。",
                en: "By chapter, keeping the original page number of each highlight.",
              },
              locale,
            ),
          },
        } as const)
      : null;
  const dispatched = phase >= 3 ? workers : [];
  const waiting = workers[1].status === "waiting_approval";
  const replying = useLabClockValue(clock, (s) => s.timeMs < clock.duration);
  const review = replying
    ? pick({ zh: "正在回复 · 1 项待确认", en: "Replying · 1 pending" }, locale)
    : pick({ zh: "等你确认导出", en: "Waiting to export" }, locale);
  const activity = (
    [
      { label: pick({ zh: "正在思考", en: "Thinking" }, locale), pose: "think" },
      { label: pick({ zh: "正在查找标注", en: "Finding highlights" }, locale), pose: "read" },
      { label: pick({ zh: "正在读标注", en: "Reading" }, locale), pose: "read" },
      {
        label: pick({ zh: "和两位助手一起整理", en: "Working with two helpers" }, locale),
        pose: undefined,
      },
      { label: pick({ zh: "正在核对书目", en: "Checking titles" }, locale), pose: "read" },
      { label: waiting ? review : undefined, pose: waiting && !replying ? "wait" : undefined },
    ] as const
  )[phase];
  return {
    clock,
    starts,
    replyStart: REPLY_START_MS,
    locale,
    phase,
    presence: activity?.label,
    pose: activity?.pose,
    waiting,
    decision,
    appearance: resolveExodusAppearance(theme),
    workers: dispatched,
    activeWorkers: dispatched.filter(
      (w) => w.status === "running" || w.status === "waiting_approval",
    ),
    message: reply && { recipient, reply },
    selected: selection?.run === run ? workers.find((w) => w.id === selection.id) : undefined,
    open: (id: string) => select({ run, id }),
    close: () => select(undefined),
    decide: (value: Decision) => {
      setAnswer({ run, decision: value });
      select(undefined);
    },
  };
}

export const WorkContext = createContext<ReturnType<typeof useScenario> | null>(null);

export function useLabScript(locale: LabRenderContext["locale"]) {
  const work = use(WorkContext);
  const script = STREAMING_SCRIPTS[locale];
  return work
    ? { ...script, ...readingSamples[locale] }
    : { ...script, schedule: STREAM_SCHEDULES[locale] };
}

export function WorkReplay({
  context,
  children,
}: {
  context: LabRenderContext;
  children: ReactNode;
}) {
  return <WorkContext value={useScenario(context)}>{children}</WorkContext>;
}

export function IslandActivity({ replying }: { replying: boolean }) {
  const work = use(WorkContext);
  const workers = work?.activeWorkers;
  if (workers?.length) {
    return (
      <span data-island-workers="" aria-hidden="true">
        {workers.map((worker) => (
          <WorkerAvatar
            key={worker.id}
            model={worker.model}
            size="xs"
            running={worker.status === "running"}
          />
        ))}
      </span>
    );
  }
  const Icon = work?.phase === 0 ? Brain : PencilSimple;
  return replying && <Icon data-island-activity="" size={13} aria-hidden="true" />;
}

export function IslandWorkers({ islandId }: { islandId: string }) {
  const work = use(WorkContext);
  if (!work?.activeWorkers.length) return null;
  return (
    <CompanionWorkers
      workers={work.activeWorkers.map((w) => ({
        id: w.id,
        title: w.title,
        modelLabel: w.model,
        responsibleBotName: "Mira",
        state: w.status === "running" ? "running" : "waiting",
        elapsedLabel:
          w.status === "running"
            ? pick({ zh: "进行中", en: "Working" }, work.locale)
            : pick({ zh: "待确认", en: "Review" }, work.locale),
      }))}
      onOpenWorker={(id) => {
        document.getElementById(islandId)?.hidePopover();
        work.open(id);
      }}
    />
  );
}

function showDialog(node: HTMLDialogElement | null) {
  node?.showModal();
  return () => node?.close();
}

export function WorkerPreview() {
  const work = use(WorkContext);
  if (!work?.selected) return null;
  const { selected, decision, locale, decide } = work;
  return (
    <dialog data-work-dialog="" aria-label={selected.title} ref={showDialog} onCancel={work.close}>
      <WorkerReadOnlyView
        title={selected.title}
        status={selected.status}
        brief={selected.brief}
        modelLabel={selected.model}
        traceSlot={<code data-work-tool="">{workerTool}</code>}
        appearance={work.appearance}
        dispatchedByName="Mira"
        responsibleBotName="Mira"
        onBack={work.close}
        requests={
          work.message?.recipient.id === selected.id
            ? [work.message.reply]
            : selected.id === "notes" && work.phase >= 4
              ? [
                  {
                    kind: "permission_approval",
                    id: "save",
                    scope: pick({ zh: "实验室模拟", en: "Lab simulation" }, locale),
                    action: pick(
                      {
                        zh: "将 18 条标注写入「阅读笔记.md」。本次演示不会写入磁盘。",
                        en: "Save 18 highlights to Reading notes.md. This demo never writes to disk.",
                      },
                      locale,
                    ),
                    status: decision ?? "awaiting_user",
                  },
                ]
              : []
        }
        onApproveRequest={() => decide("approved")}
        onDenyRequest={() => decide("denied")}
        {...(selected.status === "completed" && { result: { summary: selected.done } })}
      />
    </dialog>
  );
}
