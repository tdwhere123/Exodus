import { pick } from "../i18n/localizedCopy";
import { TimelineHandoffDivider } from "~/domains/conversation/handoff/TimelineHandoffDivider";
import { TurnChangeCapsule } from "~/domains/conversation/handoff/TurnChangeCapsule";
import { ConversationToolTrace } from "~/domains/conversation/trace/ConversationToolTrace";
import { ForkAnchorCard } from "~/domains/conversation/fork/ForkAnchorCard";
import { SORT_FILES } from "../workbench/workspaceCopies";
import type { SpecimenContext } from "../specimenData";
import { forkTitle } from "./botHistories";
import { DelegatedWork } from "./WorkerDetail";

const ASTRA_MODEL = "GPT-6.2 Astra";
const SORT_CHECK = "vp test contacts/order";

export function HistoryDetails({
  context,
  turn,
  jump,
}: {
  context: SpecimenContext;
  turn: string;
  jump: (id: string) => void;
}) {
  const a = context.activity;
  switch (turn) {
    case "criteria":
      return (
        <TimelineHandoffDivider
          kind="segment-switch"
          projectName="Exodus"
          summary={pick(
            {
              zh: "带入了置顶顺序和同名联系人的约束。",
              en: "Carried over the pin-order and stable-name requirements.",
            },
            context.locale,
          )}
          handoffItems={[
            {
              id: "criteria",
              kind: "recent",
              label: pick(
                { zh: "最近对话 · 排序约定", en: "Recent turn · sorting requirements" },
                context.locale,
              ),
              onJumpToSource: () => jump("criteria"),
            },
          ]}
        />
      );
    case "review":
      return (
        <TimelineHandoffDivider
          kind="model-switch"
          modelLabel={ASTRA_MODEL}
          summary={pick(
            {
              zh: "已交接摘要与近期 6 轮。保留原验收条件。",
              en: "Passed the summary and six recent turns, including the acceptance criteria.",
            },
            context.locale,
          )}
        />
      );
    case "coding":
      return (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
          <ConversationToolTrace
            durationLabel="4.2s"
            summary={pick(
              {
                zh: "查阅 3 个文件，编辑 1 个文件，运行 1 条命令",
                en: "Read 3 files, edited 1 file, ran 1 command",
              },
              context.locale,
            )}
            steps={[
              {
                id: "plan",
                kind: "thinking",
                label: pick(
                  { zh: "核对置顶与同名排序规则", en: "Check pinning and stable ordering rules" },
                  context.locale,
                ),
              },
              {
                id: "read",
                kind: "read",
                label: pick(
                  {
                    zh: "查阅 src/contacts/order.ts 等 3 个文件",
                    en: "Read src/contacts/order.ts +2 more",
                  },
                  context.locale,
                ),
                detail: SORT_FILES.map((f) => f.path).join("\n"),
              },
              {
                id: "edit",
                kind: "edit",
                label: pick(
                  { zh: "编辑 src/contacts/order.ts", en: "Edited src/contacts/order.ts" },
                  context.locale,
                ),
              },
              {
                id: "test",
                kind: "command",
                label: pick({ zh: `运行 ${SORT_CHECK}`, en: `Ran ${SORT_CHECK}` }, context.locale),
                monoOutput: "✓ test/contacts/order.test.ts (8 tests) 42ms\n8 passed",
              },
            ]}
          />
          <DelegatedWork context={context} />
          {context.git.workspaceCopies.some((c) => c.id === "sort") && (
            <TurnChangeCapsule
              fileCount={SORT_FILES.length}
              additions={SORT_FILES.reduce((total, f) => total + f.additions, 0)}
              deletions={SORT_FILES.reduce((total, f) => total + f.deletions, 0)}
              files={SORT_FILES}
              workspaceCopyLabel={pick(
                { zh: "独立副本 · feat/sort-fix", en: "Isolated copy · feat/sort-fix" },
                context.locale,
              )}
              onOpenDiff={() => context.openCopy("sort", "diff")}
            />
          )}
        </div>
      );
    case "design":
      return (
        <TimelineHandoffDivider
          kind="compaction"
          coveredRange="08:10–09:00"
          summary={pick(
            {
              zh: "已保留副本归属和暂存区隔离的讨论。",
              en: "The summary retains the ownership and staging discussion.",
            },
            context.locale,
          )}
          handoffItems={[
            {
              id: "source",
              kind: "citation",
              label: pick({ zh: "查看原问题", en: "View original question" }, context.locale),
              onJumpToSource: () => jump("design"),
            },
          ]}
        />
      );
    case "boundary":
      return (
        <ForkAnchorCard
          title={forkTitle[context.locale]}
          turnCount={2}
          modelLabel={context.models.catalog.find((m) => m.slug === a.forkModel)!.name}
          onOpenFork={() => a.setBranch("ren", "copies")}
        />
      );
    case "lookup":
      return (
        <ConversationToolTrace
          summary={pick(
            { zh: "正在核对两条书目", en: "Checking two bibliographic records" },
            context.locale,
          )}
          status="running"
          steps={[
            {
              id: "catalog",
              kind: "search",
              status: "running",
              label: pick(
                { zh: "比对译者与版次", en: "Compare translators and editions" },
                context.locale,
              ),
            },
          ]}
        />
      );
    default:
      return null;
  }
}
