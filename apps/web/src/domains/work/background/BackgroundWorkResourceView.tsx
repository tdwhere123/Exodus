import type { PhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import { AuthAccessWriteScope, AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { useEnvironmentScope } from "~/environments/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  BotId,
  EnvironmentId,
  RequestId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { BackgroundWorkFilter } from "@exodus/contracts/protocol/resource-ref";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import { T, useGT, useMessages } from "gt-react";
import { Activity, memo, type ReactElement, useContext, useId, useState } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { SpaceStoreContext, type SpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDomainProjection,
  useExodusPassivePhysicalResource,
} from "~/environments/exodus";
import { ArrowSquareOut, Clock, Cpu, WarningCircle } from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/ui/layout/empty";
import { Skeleton } from "~/ui/layout/skeleton";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import type { DispatchWorkerCommand } from "../worker/connected/ConnectedWorkerDelegation";
import {
  ConnectedWorkerLayerView,
  WorkerLayerSurface,
  useWorkerCommands,
  type WorkerLayerSurfaceProps,
  type ReadWorkerArtifact,
} from "../worker/connected/ConnectedWorkerLayerView";
import {
  bringWorkerIntoConversationDraft,
  buildCancelWorkerEnvelope,
  buildRetryWorkerEnvelope,
  describeGlobalHostResourceNotice,
  groupBackgroundWorkItems,
  projectWorkerDelegations,
  type BackgroundWorkDispatcherFilter,
  type GlobalHostResourceNotice,
  type ProjectedWorkerDelegation,
  type WorkerThreadDetailInput,
} from "../worker/connected/workerProjection";
import {
  BackgroundWorkHistoryFooter,
  BackgroundWorkSection,
  BackgroundWorkWidget,
} from "./BackgroundWorkList";
import { useWorkHistory, type WorkHistoryView } from "../history/workHistoryQuery";
import { applyWorkHistory } from "./workHistory";
import "./background-work.css";

export interface BackgroundWorkWorkspaceProps {
  readonly canDecideHostGrants?: boolean | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly compact?: ViewProps<"background-work">["compact"];
  readonly onFloat?: ViewProps<"background-work">["onFloat"];
  readonly readArtifact?: ReadWorkerArtifact | undefined;
  readonly domainState: DomainProjectionState;
  readonly status?: "loading" | "ready" | "error" | undefined;
  readonly errorMessage?: string | undefined;
  readonly connectSelectedWorker?: boolean | undefined;
  readonly initialFilter?: BackgroundWorkFilter | undefined;
  readonly initialDispatcherFilter?: BackgroundWorkDispatcherFilter | undefined;
  readonly physicalResourceWait?: PhysicalResourceWaitSummary | null | undefined;
  readonly physicalResourceAdmission?:
    | Pick<PhysicalResourceAdmissionProjectionSnapshotSchema, "operations">
    | null
    | undefined;
  readonly threadDetailsByThreadId?:
    | Readonly<Record<string, WorkerThreadDetailInput | undefined>>
    | undefined;
  readonly nowMs?: number | undefined;
  readonly interactionStore?:
    | (Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText"> &
        Partial<Pick<InteractionTargetStore, "setDraftSelection">>)
    | undefined;
  readonly spaceStore?:
    | Pick<SpaceStore, "popTemporaryLayer" | "openResourceInTemporaryLayer">
    | undefined;
  readonly dispatchCommand?: DispatchWorkerCommand | undefined;
  readonly dispatchProjectDecision?: WorkerLayerSurfaceProps["dispatchProjectDecision"];
  readonly createRequestId?: (() => RequestId) | undefined;
  readonly onSelectedWorkItemChange?: ((workItemId: WorkItemId | null) => void) | undefined;
}

// Keep the open question form intact while Activity disconnects its effects and the thread subscription is off.
const RetainedWorker = memo(
  ({ children }: { readonly children: ReactElement | null }) => children,
  (_, next) => next.children === null,
);

export function BackgroundWorkWorkspace(props: BackgroundWorkWorkspaceProps) {
  const resolveMessages = useMessages();
  const [dispatcherFilter, setDispatcherFilter] = useState<BackgroundWorkDispatcherFilter>(
    props.initialDispatcherFilter ?? "all",
  );
  const [botFilter, setBotFilter] = useState<BotId | "all">(
    props.initialFilter?.responsibleBotId ?? "all",
  );
  const [selectedWorkItemId, setSelectedWorkItemId] = useState<WorkItemId | null>(
    props.initialFilter?.workItemId ?? null,
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const workspace = useContext(SpaceStoreContext);
  const spaceStore = props.spaceStore ?? workspace;
  const actions = useWorkerActions(props, interactionStore, setFeedback, setActionError);
  const loadStatus = props.status ?? "ready";

  const selectWorkItem = (workItemId: WorkItemId | null) => {
    setSelectedWorkItemId(workItemId);
    props.onSelectedWorkItemChange?.(workItemId);
  };

  const projectionInput = {
    domainState: props.domainState,
    physicalResourceWait: props.physicalResourceWait,
    physicalResourceAdmission: props.physicalResourceAdmission,
    ...(props.threadDetailsByThreadId === undefined
      ? {}
      : { threadDetailsByThreadId: props.threadDetailsByThreadId }),
    ...(props.nowMs === undefined ? {} : { nowMs: props.nowMs }),
    resolve: resolveMessages,
  };
  const delegations = projectWorkerDelegations(projectionInput);

  const detail =
    selectedWorkItemId === null
      ? null
      : renderWorkerDetail(
          props,
          selectedWorkItemId,
          delegations,
          selectWorkItem,
          spaceStore,
          interactionStore,
        );

  const listFilter = props.initialFilter
    ? {
        ...(props.compact && props.initialFilter.workItemId
          ? { workItemId: props.initialFilter.workItemId }
          : {}),
        ...(props.initialFilter.originConversationId
          ? { originConversationId: props.initialFilter.originConversationId }
          : {}),
        ...(props.initialFilter.projectId ? { projectId: props.initialFilter.projectId } : {}),
        ...(props.initialFilter.status ? { status: props.initialFilter.status } : {}),
      }
    : undefined;

  const history = useWorkHistory(
    props.environmentId ?? null,
    props.connectSelectedWorker === true && (selectedWorkItemId === null || Boolean(props.compact)),
    {
      ...(listFilter === undefined ? {} : { filter: listFilter }),
      dispatcher: dispatcherFilter,
      ...(botFilter === "all" ? {} : { responsibleBotId: botFilter }),
      order: props.compact ? "updated_desc" : "created_asc",
      limit: props.compact ? 3 : 20,
    },
    props.domainState,
  );
  if (detail && !props.compact) return <>{detail}</>;

  const grouped = applyWorkHistory(
    groupBackgroundWorkItems(delegations, {
      resourceFilter: listFilter,
      dispatcher: dispatcherFilter,
      responsibleBotId: botFilter,
    }),
    history,
    projectionInput,
  );

  const { compact } = props;
  if (compact) {
    return (
      <>
        {detail}
        <BackgroundWorkWidget
          grouped={grouped}
          history={history}
          status={loadStatus}
          errorMessage={props.errorMessage}
          onInspect={(id) => {
            selectWorkItem(id);
            compact.expand();
          }}
        />
      </>
    );
  }

  const resetFilters = () => {
    setDispatcherFilter("all");
    setBotFilter("all");
  };
  const hostNotice =
    loadStatus === "ready"
      ? describeGlobalHostResourceNotice(props.physicalResourceWait, resolveMessages)
      : null;
  return (
    <section data-slot="background-work-workspace" aria-busy={loadStatus === "loading"}>
      <header data-slot="background-work-header">
        <BackgroundWorkTitle
          grouped={grouped}
          ready={loadStatus === "ready" && (history === null || history.page !== null)}
          onFloat={props.onFloat}
        />
        <BackgroundWorkFilters
          grouped={grouped}
          dispatcherFilter={dispatcherFilter}
          botFilter={botFilter}
          setDispatcherFilter={setDispatcherFilter}
          setBotFilter={setBotFilter}
          resetFilters={resetFilters}
        />
        {hostNotice && <BackgroundWorkHostStatus notice={hostNotice} />}
        <BackgroundWorkFeedback feedback={feedback} error={actionError} />
      </header>
      <BackgroundWorkBody
        props={props}
        grouped={grouped}
        history={history}
        selectWorkItem={selectWorkItem}
        resetFilters={resetFilters}
        actions={actions}
      />
    </section>
  );
}

type WorkGroups = ReturnType<typeof groupBackgroundWorkItems>;
type SelectWorkItem = (id: WorkItemId | null) => void;
type DraftStore = NonNullable<BackgroundWorkWorkspaceProps["interactionStore"]>;

function renderWorkerDetail(
  props: BackgroundWorkWorkspaceProps,
  selectedWorkItemId: WorkItemId,
  delegations: readonly ProjectedWorkerDelegation[],
  selectWorkItem: SelectWorkItem,
  spaceStore: NonNullable<BackgroundWorkWorkspaceProps["spaceStore"]>,
  interactionStore: DraftStore,
) {
  const selected = delegations.find((candidate) => candidate.id === selectedWorkItemId);
  const selectedThreadId = selected?.currentAttempt?.childThreadId;
  const selectedThreadDetail = selectedThreadId
    ? props.threadDetailsByThreadId?.[selectedThreadId]
    : undefined;
  const openedDirectly = props.initialFilter?.workItemId === selectedWorkItemId;
  const onBack = () => {
    if (openedDirectly && spaceStore.popTemporaryLayer()) return;
    selectWorkItem(null);
  };

  return (
    <Activity key={selectedWorkItemId} mode={props.compact ? "hidden" : "visible"}>
      <RetainedWorker>
        {props.compact ? null : props.connectSelectedWorker ? (
          <ConnectedWorkerLayerView
            environmentId={props.environmentId}
            workItemId={selectedWorkItemId}
            interactionStore={interactionStore}
            spaceStore={spaceStore}
            onBack={onBack}
          />
        ) : (
          <WorkerLayerSurface
            canDecideHostGrants={props.canDecideHostGrants}
            environmentId={props.environmentId}
            readArtifact={props.readArtifact}
            domainState={props.domainState}
            workItemId={selectedWorkItemId}
            status={props.status ?? "ready"}
            physicalResourceWait={props.physicalResourceWait}
            physicalResourceAdmission={props.physicalResourceAdmission}
            threadDetail={selectedThreadDetail}
            nowMs={props.nowMs}
            interactionStore={interactionStore}
            spaceStore={spaceStore}
            dispatchCommand={props.dispatchCommand}
            dispatchProjectDecision={props.dispatchProjectDecision}
            createRequestId={props.createRequestId ?? newExodusRequestId}
            onBack={onBack}
          />
        )}
      </RetainedWorker>
    </Activity>
  );
}

function useWorkerActions(
  props: BackgroundWorkWorkspaceProps,
  interactionStore: DraftStore,
  setFeedback: (message: string) => void,
  setActionError: (message: string | null) => void,
) {
  const gt = useGT();
  const createRequestId = props.createRequestId ?? newExodusRequestId;
  const handleBringIntoConversation = (item: ProjectedWorkerDelegation) => {
    const result = bringWorkerIntoConversationDraft(interactionStore, {
      workItemId: item.id,
      title: item.row.title,
      responsibleBotName: item.responsibleBotName,
    });
    setFeedback(
      result.inserted
        ? gt("Added reference to conversation draft.")
        : gt("Select a conversation first to insert a draft reference."),
    );
  };

  const handleCancel = async (item: ProjectedWorkerDelegation) => {
    if (!props.dispatchCommand || !item.canCancel) return;
    setActionError(null);
    try {
      const ok = await props.dispatchCommand(
        buildCancelWorkerEnvelope(item.workItem, createRequestId()),
      );
      if (ok === false) {
        setActionError(gt("Could not stop {title}. Try again.", { title: item.row.title }));
      }
    } catch {
      setActionError(gt("Could not stop {title}. Try again.", { title: item.row.title }));
    }
  };

  const handleRetry = async (item: ProjectedWorkerDelegation) => {
    if (!props.dispatchCommand) return;
    const envelope = buildRetryWorkerEnvelope(item.workItem, createRequestId());
    if (!envelope) return;
    setActionError(null);
    try {
      const ok = await props.dispatchCommand(envelope);
      if (ok === false) {
        setActionError(gt("Could not retry {title}. Try again.", { title: item.row.title }));
      }
    } catch {
      setActionError(gt("Could not retry {title}. Try again.", { title: item.row.title }));
    }
  };

  return {
    onBringIntoConversation: handleBringIntoConversation,
    onCancel: props.dispatchCommand ? handleCancel : undefined,
    onRetry: props.dispatchCommand ? handleRetry : undefined,
  };
}

function BackgroundWorkTitle({
  grouped,
  ready,
  onFloat,
}: {
  grouped: WorkGroups;
  ready: boolean;
  onFloat: BackgroundWorkWorkspaceProps["onFloat"];
}) {
  const gt = useGT();
  return (
    <div data-slot="background-work-title-row">
      <div data-slot="background-work-heading">
        <h2 data-slot="background-work-title">
          <T>Background work</T>
        </h2>
        {onFloat && (
          <Button
            aria-label={gt("Show as widget")}
            onClick={onFloat}
            size="icon-xs"
            variant="ghost-muted"
          >
            <ArrowSquareOut aria-hidden="true" size={14} />
          </Button>
        )}
      </div>
      {ready && (
        <span data-slot="background-work-count">
          {gt("{filtered} of {total}", {
            filtered: grouped.filteredCount,
            total: grouped.totalCount,
          })}
        </span>
      )}
    </div>
  );
}

function BackgroundWorkHostStatus({ notice }: { readonly notice: GlobalHostResourceNotice }) {
  return (
    <Alert
      variant={notice.status === "constrained" ? "warning" : "subtle"}
      data-slot="background-work-host-status"
      data-host-status={notice.status}
      role="status"
    >
      <Cpu size={15} aria-hidden="true" />
      <AlertTitle>{notice.title}</AlertTitle>
      {notice.detail && <AlertDescription>{notice.detail}</AlertDescription>}
    </Alert>
  );
}

function BackgroundWorkFeedback({
  feedback,
  error,
}: {
  feedback: string | null;
  error: string | null;
}) {
  return (
    <>
      {feedback && (
        <p data-slot="background-work-feedback" role="status">
          {feedback}
        </p>
      )}
      {error && (
        <Alert variant="error" role="alert">
          <WarningCircle size={15} aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

function BackgroundWorkFilters({
  grouped,
  dispatcherFilter,
  botFilter,
  setDispatcherFilter,
  setBotFilter,
  resetFilters,
}: {
  grouped: WorkGroups;
  dispatcherFilter: BackgroundWorkDispatcherFilter;
  botFilter: BotId | "all";
  setDispatcherFilter: (value: BackgroundWorkDispatcherFilter) => void;
  setBotFilter: (value: BotId | "all") => void;
  resetFilters: () => void;
}) {
  const gt = useGT();
  const botSelectId = useId();
  const hasActiveFilters = dispatcherFilter !== "all" || botFilter !== "all";
  const botSelectItems: ReadonlyArray<{ readonly value: BotId | "all"; readonly label: string }> = [
    { value: "all", label: gt("All Bots") },
    ...grouped.bots.map((bot) => ({ value: bot.botId, label: bot.name })),
  ];
  const dispatcherOptions: ReadonlyArray<{
    readonly value: BackgroundWorkDispatcherFilter;
    readonly label: string;
  }> = [
    { value: "all", label: gt("All dispatchers") },
    { value: "bot", label: gt("Bot") },
    { value: "automation", label: gt("Automation") },
  ];

  return (
    <div data-slot="background-work-filters">
      <div
        data-slot="background-work-dispatcher-group"
        role="group"
        aria-label={gt("Filter by dispatcher")}
      >
        {dispatcherOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            data-slot="background-work-filter-chip"
            aria-pressed={dispatcherFilter === option.value}
            onClick={() => setDispatcherFilter(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div data-slot="background-work-bot-filter">
        <label htmlFor={botSelectId}>
          <T>Responsible Bot</T>
        </label>
        <Select<BotId | "all">
          items={[...botSelectItems]}
          value={botFilter}
          onValueChange={(value) => {
            if (value !== null) setBotFilter(value);
          }}
        >
          <SelectTrigger
            id={botSelectId}
            data-slot="background-work-bot-select"
            aria-label={gt("Responsible Bot")}
            size="compact"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {botSelectItems.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {hasActiveFilters && (
        <Button size="compact" variant="ghost-muted" onClick={resetFilters}>
          <T>Reset filters</T>
        </Button>
      )}
    </div>
  );
}

function BackgroundWorkBody({
  props,
  grouped,
  history,
  selectWorkItem,
  resetFilters,
  actions,
}: {
  props: BackgroundWorkWorkspaceProps;
  grouped: WorkGroups;
  history: WorkHistoryView | null;
  selectWorkItem: SelectWorkItem;
  resetFilters: () => void;
  actions: ReturnType<typeof useWorkerActions>;
}) {
  const gt = useGT();
  const loadStatus = props.status ?? "ready";
  const confirmedCounts = history === null || history.page !== null;
  const hasRows =
    grouped.needsYou.length > 0 || grouped.running.length > 0 || grouped.completed.length > 0;
  return (
    <div data-slot="background-work-body">
      {loadStatus === "loading" && (
        <div data-slot="background-work-state" role="status">
          <T>Loading background work…</T>
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      )}

      {loadStatus === "error" && (
        <Alert variant="error">
          <WarningCircle size={16} aria-hidden="true" />
          <AlertDescription>
            {props.errorMessage ?? gt("Unable to load background work.")}
          </AlertDescription>
        </Alert>
      )}

      {loadStatus === "ready" && confirmedCounts && grouped.totalCount === 0 && !hasRows && (
        <Empty size="compact">
          <EmptyMedia>
            <Clock size={18} aria-hidden="true" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>
              <T>No background work yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Workers delegated by Bots or Automations will appear here.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {loadStatus === "ready" &&
        confirmedCounts &&
        grouped.totalCount > 0 &&
        grouped.filteredCount === 0 &&
        !hasRows && (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>
                <T>No matching background work</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Adjust the dispatcher or responsible Bot filter to see more Workers.</T>
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" variant="secondary" onClick={resetFilters}>
                <T>Clear filters</T>
              </Button>
            </EmptyContent>
          </Empty>
        )}

      {loadStatus === "ready" && (hasRows || history !== null) && (
        <div data-slot="background-work-sections">
          <BackgroundWorkSection
            sectionKey="needs-you"
            title={gt("Needs You")}
            items={grouped.needsYou}
            onInspect={selectWorkItem}
            {...actions}
          />
          <BackgroundWorkSection
            sectionKey="running"
            title={gt("Running")}
            items={grouped.running}
            onInspect={selectWorkItem}
            {...actions}
          />
          <BackgroundWorkSection
            sectionKey="completed"
            title={gt("Completed")}
            items={grouped.completed}
            onInspect={selectWorkItem}
            {...actions}
          />
          <BackgroundWorkHistoryFooter history={history} />
        </div>
      )}
    </div>
  );
}

export default function BackgroundWorkResourceView(props: ViewProps<"background-work">) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId: EnvironmentId | null = props.visible ? primaryEnvironmentId : null;
  const domain = useExodusDomainProjection(targetEnvironmentId, [
    "bots",
    "bindings",
    "conversations",
    "projectGrantRequests",
    "workItems",
    "workAttempts",
    "workDeliveries",
    "workRevision",
  ]);
  const physicalResource = useExodusPassivePhysicalResource(targetEnvironmentId);
  const canWriteAccess = useEnvironmentScope(targetEnvironmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(targetEnvironmentId, AuthOrchestrationOperateScope);
  const commands = useWorkerCommands(canOperate ? targetEnvironmentId : null);

  const status =
    domain.status === "error" ? "error" : domain.status !== "ready" ? "loading" : "ready";

  return (
    <BackgroundWorkWorkspace
      canDecideHostGrants={canWriteAccess && canOperate}
      environmentId={targetEnvironmentId}
      compact={props.compact}
      onFloat={props.onFloat}
      domainState={domain.state}
      status={status}
      initialFilter={props.resource.filter}
      connectSelectedWorker
      physicalResourceWait={physicalResource.waitSummary}
      physicalResourceAdmission={physicalResource.admission.state}
      {...commands}
    />
  );
}
