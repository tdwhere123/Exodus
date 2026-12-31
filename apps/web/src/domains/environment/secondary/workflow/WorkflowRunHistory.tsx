import { useId, useState } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import type { WorkflowCounts, WorkflowRun } from "@exodus/contracts/workflow";
import { CaretDown, FlowArrow } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { WorkflowRunStatusBadge } from "./WorkflowRunDetail";
import { workflowDisplayTitle } from "./workflowLanes";

export function WorkflowRunHistory({
  runs,
  sourceCount,
  runId,
  search,
  setSearch,
  choose,
  filtered,
  hasDefinitions,
  totals,
}: {
  readonly runs: readonly WorkflowRun[];
  readonly sourceCount: number;
  readonly runId: string | null;
  readonly search: string;
  readonly setSearch: (value: string) => void;
  readonly choose: (id: string) => void;
  readonly filtered: boolean;
  readonly hasDefinitions: boolean;
  readonly totals: WorkflowCounts | null;
}) {
  const gt = useGT(),
    locale = useLocale();
  const [open, setOpen] = useState(filtered);
  const listId = useId();
  const noMatch = runs.length === 0 && runId === null;
  const canChoose =
    sourceCount > 1 ||
    filtered ||
    search.length > 0 ||
    (runId !== null && !runs.some((run) => run.runId === runId));
  if (!canChoose && !noMatch) return null;
  return (
    <section data-slot="workflow-run-history" aria-label={gt("Recent workflow runs")}>
      {canChoose && (
        <header>
          <button
            type="button"
            data-slot="workflow-history-toggle"
            aria-expanded={open || noMatch}
            aria-controls={listId}
            onClick={() => setOpen((value) => !value)}
          >
            <FlowArrow size={15} aria-hidden />
            <T>Recent runs</T>
            <span>{runs.length}</span>
            <CaretDown size={13} aria-hidden />
          </button>
          {totals !== null && !filtered && !search && (
            <div data-slot="workflow-history-counts">
              {totals.needsYou > 0 && (
                <span>
                  <T>
                    <Var>{totals.needsYou}</Var> need attention
                  </T>
                </span>
              )}
              {totals.active > 0 && (
                <span>
                  <T>
                    <Var>{totals.active}</Var> active
                  </T>
                </span>
              )}
            </div>
          )}
        </header>
      )}
      <RevealDisclosure id={listId} open={open || noMatch}>
        {canChoose && (
          <Input
            type="search"
            size="compact"
            aria-label={gt("Search recent runs")}
            placeholder={gt("Search recent runs")}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        )}
        {noMatch ? (
          <div className="flex flex-col items-center gap-2 py-10 text-xs text-(color:--ex-text-muted)">
            <FlowArrow size={22} aria-hidden />
            {search || filtered ? (
              <T>No matching recent runs.</T>
            ) : !hasDefinitions ? (
              <>
                <strong>
                  <T>No workflow definitions are registered.</T>
                </strong>
                <T>Create a workflow in the canvas, then start it to see its progress here.</T>
              </>
            ) : (
              <T>No workflow runs yet.</T>
            )}
          </div>
        ) : (
          <div data-slot="workflow-history-list">
            {runs.map((run) => (
              <button
                type="button"
                key={run.runId}
                aria-pressed={run.runId === runId}
                onClick={() => {
                  choose(run.runId);
                  setOpen(false);
                }}
              >
                <span>{workflowDisplayTitle(run)}</span>
                <time dateTime={run.startedAt}>
                  {new Date(run.startedAt).toLocaleString(locale, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
                <WorkflowRunStatusBadge status={run.status} />
              </button>
            ))}
          </div>
        )}
      </RevealDisclosure>
    </section>
  );
}
