import { T } from "gt-react";
import { useState } from "react";
import { Button } from "~/ui/primitives/button";
import { workspaceCopies } from "../workbench/workspaceCopies";
import { pick } from "../i18n/localizedCopy";
import { WorkerDelegationCard } from "~/domains/work/worker/WorkerDelegationCard";
import { WorkerReadOnlyView } from "~/domains/work/worker/WorkerReadOnlyView";
import type { WorkerIdentity } from "~/domains/work/worker/workerTypes";
import type { SpecimenContext } from "../specimenData";

export function workerSummaries(context: SpecimenContext) {
  const bot = context.directory.profiles.mira;
  return context.git.workspaceCopies.flatMap((copy) =>
    copy.workerId && !context.activity.approval[copy.workerId]
      ? [
          {
            id: copy.workerId,
            title: copy.label!,
            elapsedLabel: copy.id === "sort" ? "2m" : "48s",
            state: copy.id === "sort" ? ("running" as const) : ("finishing" as const),
            workCopyLabel:
              pick({ zh: "独立副本 · ", en: "Isolated copy · " }, context.locale) + copy.branch,
            responsibleBotName: bot?.name ?? "Mira",
            responsibleBotPortraitSrc: bot?.portraitSrc ?? "",
          },
        ]
      : [],
  );
}
function workerIdentity(context: SpecimenContext, id: string): WorkerIdentity {
  const copy = workspaceCopies(context.locale).find((c) => c.workerId === id)!;
  const available = context.git.workspaceCopies.some((c) => c.id === copy.id);
  const bot = context.directory.profiles.mira,
    decision = context.activity.approval[id];
  return {
    title: copy.label!,
    status: decision === "approved" ? "completed" : decision === "denied" ? "failed" : "running",
    dispatchedByName: bot?.name ?? "Mira",
    responsibleBotName: bot?.name ?? "Mira",
    responsibleBotPortraitSrc: bot?.portraitSrc ?? "",
    workspaceCopyLabel: available
      ? pick({ zh: "独立副本 · ", en: "Isolated copy · " }, context.locale) + copy.branch
      : undefined,
    onOpenWorkspaceCopy: available ? () => context.openCopy(id, "git") : undefined,
  };
}
export function DelegatedWork({ context, id }: { context: SpecimenContext; id: string }) {
  return (
    <WorkerDelegationCard
      {...workerIdentity(context, id)}
      onOpenWorker={() => context.openWorker(id)}
    />
  );
}
export function WorkerDetail({ context, id }: { context: SpecimenContext; id: string }) {
  const [cancelled, setCancelled] = useState(false);
  const [retryPending, setRetryPending] = useState(false);
  const identity = workerIdentity(context, id),
    { activity } = context,
    sort = id === "sort";
  const decision = retryPending ? "pending" : (activity.approval[id] ?? "pending");
  const status = cancelled
    ? "cancelled"
    : decision === "approved"
      ? "completed"
      : decision === "denied"
        ? "failed"
        : "waiting_approval";
  function decide(nextDecision: "approved" | "denied") {
    activity.decide(id, nextDecision);
    setRetryPending(false);
  }
  const summary = sort
    ? pick(
        {
          zh: "同名联系人现在保持原有顺序，置顶联系人始终排在最前。",
          en: "Equal names retain their original order, with pinned contacts first.",
        },
        context.locale,
      )
    : pick(
        { zh: "评审笔记已按日期整理。", en: "Review notes are now organized by date." },
        context.locale,
      );
  function bring(label: string) {
    activity.reference(
      context.draftKey,
      pick({ zh: "后台助手 · ", en: "Worker · " }, context.locale) + label,
    );
    activity.setWorker(null);
  }
  const checkReport = pick({ zh: "检查报告", en: "Check report" }, context.locale);
  return (
    <div className="h-full overflow-y-auto scrollbar-gutter-both">
      <WorkerReadOnlyView
        {...identity}
        status={status}
        onBack={() => activity.setWorker(null)}
        onCancel={() => setCancelled(true)}
        onRetry={() => {
          setCancelled(false);
          setRetryPending(true);
        }}
        steps={[
          {
            id: "read",
            label: pick({ zh: "核对输入", en: "Inspect input" }, context.locale),
            detail: sort ? "src/contacts/order.ts" : "docs/sync-notes.md",
          },
          {
            id: "check",
            label: pick({ zh: "验证变更", en: "Verify changes" }, context.locale),
            monoOutput: sort
              ? pick(
                  { zh: "contacts/order · 8 项检查通过", en: "contacts/order · 8 passed" },
                  context.locale,
                )
              : pick(
                  { zh: "docs · 已检查 3 个链接", en: "docs · 3 links checked" },
                  context.locale,
                ),
          },
        ]}
        requests={[
          {
            id: "detail",
            kind: "detail_question",
            question: sort
              ? pick(
                  {
                    zh: "同名联系人要按最近聊天时间重排吗？",
                    en: "Should equal names be sorted by recency?",
                  },
                  context.locale,
                )
              : pick(
                  { zh: "笔记按日期还是按作者整理？", en: "Group notes by date or author?" },
                  context.locale,
                ),
            status: "bot_answered",
            botAnswer: {
              botName: identity.responsibleBotName,
              portraitSrc: identity.responsibleBotPortraitSrc ?? "",
              answer: sort
                ? pick(
                    {
                      zh: "保留原顺序，避免列表跳动。",
                      en: "Keep the existing order to avoid jumps.",
                    },
                    context.locale,
                  )
                : pick(
                    { zh: "按日期，保留作者署名。", en: "By date, keeping author names." },
                    context.locale,
                  ),
            },
            userAnswers: activity.overrides[id] ?? [],
          },
          {
            id: "permission",
            kind: "permission_approval",
            scope: pick({ zh: "写入项目文件", en: "Write project files" }, context.locale),
            projectName: "Exodus",
            action: pick(
              {
                zh: "将核对后的改动写入工作副本",
                en: "Write the reviewed changes to the workspace copy",
              },
              context.locale,
            ),
            status: cancelled ? "expired" : decision === "pending" ? "awaiting_user" : decision,
          },
        ]}
        onOverrideQuestion={(_, answer) => activity.override(id, answer)}
        onApproveRequest={() => decide("approved")}
        onDenyRequest={() => decide("denied")}
        result={{ summary }}
        onBringIntoConversation={() => bring(identity.title)}
      />
      {status !== "completed" && (
        <section className="mx-auto flex w-full max-w-[720px] items-center justify-between gap-2 px-6 pb-6 pt-4 text-sm">
          <span>
            {checkReport} · {sort ? "contacts/order" : "docs"}
          </span>
          <Button
            variant="outline"
            size="compact"
            onClick={() => bring(identity.title + " · " + checkReport)}
          >
            <T>Bring into conversation</T>
          </Button>
        </section>
      )}
    </div>
  );
}
