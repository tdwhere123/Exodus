import { TurnChangeCapsule } from "~/domains/conversation/handoff/TurnChangeCapsule";
import { WorkerDelegationCard } from "~/domains/work/worker/WorkerDelegationCard";
import { WorkerDelegationStack } from "~/domains/work/worker/WorkerDelegationStack";
import { WorkerReadOnlyView } from "~/domains/work/worker/WorkerReadOnlyView";
import type {
  WorkerPermissionApproval,
  WorkerStackItem,
  WorkerStep,
} from "~/domains/work/worker/workerTypes";

import { pick } from "../i18n/localizedCopy";
import { SPECIMEN_WORKER_MODELS, type SpecimenContext } from "../specimenData";
import { SORT_FILES, workspaceCopies } from "../workbench/workspaceCopies";

export function workerSummaries(context: SpecimenContext) {
  const bot = context.directory.profiles.mira;
  return context.git.workspaceCopies.flatMap((copy) =>
    copy.workerId && !context.activity.approval[copy.workerId]
      ? [
          {
            id: copy.workerId,
            title: copy.label!,
            elapsedLabel: copy.id === "sort" ? "2m" : "48s",
            state: copy.id === "sort" ? ("waiting" as const) : ("running" as const),
            modelLabel: copy.workerModel ?? SPECIMEN_WORKER_MODELS[copy.workerId]!,
            workCopyLabel:
              pick({ zh: "独立副本 · ", en: "Isolated copy · " }, context.locale) + copy.branch,
            responsibleBotName: bot?.name ?? "Mira",
            responsibleBotPortraitSrc: bot?.portraitSrc ?? "",
          },
        ]
      : [],
  );
}

function workerItem(context: SpecimenContext, id: string): WorkerStackItem {
  const copy = workspaceCopies(context.locale).find((c) => c.workerId === id)!;
  const available = context.git.workspaceCopies.some((c) => c.id === copy.id);
  const bot = context.directory.profiles.mira,
    decision = context.activity.approval[id];
  const status: WorkerStackItem["status"] =
    decision === "approved"
      ? "completed"
      : decision === "denied"
        ? "failed"
        : decision === "cancelled"
          ? "cancelled"
          : id === "sort"
            ? "waiting_approval"
            : "running";
  return {
    title: copy.label!,
    id,
    elapsedLabel: id === "sort" ? "2m" : "48s",
    onOpenWorker: () => context.openWorker(id),
    status,
    ...(status === "waiting_approval"
      ? {
          quickActionLabel: pick({ zh: "批准", en: "Approve" }, context.locale),
          onQuickAction: () => context.activity.decide(id, "approved"),
        }
      : {}),
    modelLabel: copy.workerModel ?? SPECIMEN_WORKER_MODELS[id]!,
    dispatchedByName: bot?.name ?? "Mira",
    responsibleBotName: bot?.name ?? "Mira",
    responsibleBotPortraitSrc: bot?.portraitSrc ?? "",
    workspaceCopyLabel: available
      ? pick({ zh: "独立副本 · ", en: "Isolated copy · " }, context.locale) + copy.branch
      : undefined,
    onOpenWorkspaceCopy: available ? () => context.openCopy(id, "git") : undefined,
  };
}

export function DelegatedWork({ context, id }: { context: SpecimenContext; id?: string }) {
  if (id) return <WorkerDelegationCard {...workerItem(context, id)} />;
  return (
    <WorkerDelegationStack
      workers={["sort", "notes"].map((key) => workerItem(context, key))}
      elapsedLabel="2m"
    />
  );
}

export function WorkerDetail({ context, id }: { context: SpecimenContext; id: string }) {
  const identity = workerItem(context, id),
    { activity, locale } = context,
    sort = id === "sort";
  const { status } = identity;
  const decision = activity.approval[id];
  const brief = sort
    ? pick(
        {
          zh: "修复通讯录联系人排序：置顶联系人按置顶时间排在最前，同名联系人保持原有顺序，并补全回归测试。",
          en: "Fix contact rail ordering: keep pinned contacts first by pin timestamp, preserve original order for equal names, and add regression tests.",
        },
        locale,
      )
    : pick(
        {
          zh: "按日期整理 `docs/sync-notes.md` 中的评审笔记，保留作者署名并核对文内引用。",
          en: "Organize review notes in `docs/sync-notes.md` by date, keep author attribution, and verify internal links.",
        },
        locale,
      );
  const traceSummary = sort
    ? pick(
        {
          zh: "查阅 2 个文件，编辑 1 个文件，运行 1 条命令",
          en: "Read 2 files, edited 1 file, ran 1 command",
        },
        locale,
      )
    : pick({ zh: "查阅 1 个文件，整理 3 处条目", en: "Read 1 file, organized 3 entries" }, locale);
  const steps: readonly WorkerStep[] = sort
    ? [
        {
          id: "read",
          kind: "read",
          label: pick(
            { zh: "查阅 src/contacts/order.ts", en: "Read src/contacts/order.ts" },
            locale,
          ),
          detail: "src/contacts/order.ts\nsrc/contacts/rail.ts",
        },
        {
          id: "edit",
          kind: "edit",
          label: pick(
            { zh: "编辑 src/contacts/order.ts", en: "Edited src/contacts/order.ts" },
            locale,
          ),
        },
        {
          id: "check",
          kind: "command",
          label: pick(
            { zh: "运行 vp test contacts/order", en: "Ran vp test contacts/order" },
            locale,
          ),
          monoOutput: "✓ test/contacts/order.test.ts (8 tests) 42ms\n8 passed",
        },
      ]
    : [
        {
          id: "read",
          kind: "read",
          label: pick({ zh: "查阅 docs/sync-notes.md", en: "Read docs/sync-notes.md" }, locale),
        },
        {
          id: "edit",
          kind: "edit",
          label: pick({ zh: "编辑 docs/sync-notes.md", en: "Edited docs/sync-notes.md" }, locale),
          detail: pick(
            { zh: "按日期重排 3 处评审记录", en: "Reordered 3 review entries by date" },
            locale,
          ),
        },
      ];
  const summary = sort
    ? pick(
        {
          zh: "同名联系人现在保持原有顺序，置顶联系人始终排在最前。",
          en: "Equal names retain their original order, with pinned contacts first.",
        },
        locale,
      )
    : pick({ zh: "评审笔记已按日期整理。", en: "Review notes are now organized by date." }, locale);
  function bring(label: string) {
    activity.reference(
      context.draftKey,
      pick({ zh: "后台助手 · ", en: "Worker · " }, locale) + label,
    );
    activity.setWorker(null);
  }
  const checkReport = pick({ zh: "检查报告", en: "Check report" }, locale);
  const hasSortCopy = sort && context.git.workspaceCopies.some((copy) => copy.id === "sort");

  return (
    <div className="h-full min-h-0 overflow-hidden">
      <WorkerReadOnlyView
        {...identity}
        status={status}
        appearance={context.appearance}
        brief={brief}
        traceSummary={traceSummary}
        durationLabel={sort ? "4.8s" : "1.9s"}
        onBack={() => activity.setWorker(null)}
        onCancel={() => activity.decide(id, "cancelled")}
        onRetry={() => activity.decide(id, undefined)}
        steps={steps}
        requests={[
          {
            id: "detail",
            kind: "detail_question",
            questions: [
              {
                id: "detail",
                header: "",
                options: [],
                question: sort
                  ? pick(
                      {
                        zh: "同名联系人要按最近聊天时间重排吗？",
                        en: "Should equal names be sorted by recency?",
                      },
                      locale,
                    )
                  : pick(
                      { zh: "笔记按日期还是按作者整理？", en: "Group notes by date or author?" },
                      locale,
                    ),
              },
            ],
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
                    locale,
                  )
                : pick(
                    { zh: "按日期，保留作者署名。", en: "By date, keeping author names." },
                    locale,
                  ),
            },
            userAnswers: activity.overrides[id] ?? [],
          },
          ...(sort
            ? [
                {
                  id: "permission",
                  kind: "permission_approval",
                  scope: pick({ zh: "写入项目文件", en: "Write project files" }, locale),
                  projectName: "Exodus",
                  action: pick(
                    {
                      zh: "将核对后的改动写入工作副本",
                      en: "Write the reviewed changes to the workspace copy",
                    },
                    locale,
                  ),
                  status: decision === "cancelled" ? "expired" : (decision ?? "awaiting_user"),
                } satisfies WorkerPermissionApproval,
              ]
            : []),
        ]}
        onOverrideQuestion={(_, answers) => {
          const answer = answers.detail;
          if (typeof answer === "string") activity.override(id, answer);
        }}
        onApproveRequest={() => activity.decide(id, "approved")}
        onDenyRequest={() => activity.decide(id, "denied")}
        changeCapsuleSlot={
          hasSortCopy ? (
            <TurnChangeCapsule
              fileCount={SORT_FILES.length}
              additions={SORT_FILES.reduce((total, file) => total + file.additions, 0)}
              deletions={SORT_FILES.reduce((total, file) => total + file.deletions, 0)}
              files={SORT_FILES}
              workspaceCopyLabel={pick(
                { zh: "独立副本 · feat/sort-fix", en: "Isolated copy · feat/sort-fix" },
                locale,
              )}
              onOpenDiff={() => context.openCopy("sort", "diff")}
            />
          ) : undefined
        }
        result={{
          summary,
          artifacts: [
            {
              id: "report",
              label: `${checkReport} · ${sort ? "contacts/order" : "docs"}`,
            },
          ],
        }}
        onOpenArtifact={() => bring(`${identity.title} · ${checkReport}`)}
        onBringIntoConversation={() => bring(identity.title)}
      />
    </div>
  );
}
