import * as Schema from "effect/Schema";
import { RuleMatterField, useRuleMatter } from "./RuleMatterField";
import { Textarea } from "~/ui/primitives/textarea";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { useAtomValue } from "@effect/atom-react";
import { configuredSecretSources, type SecretRequestSource } from "@exodus/client-runtime/access";
import { GMAIL_OBSERVATION_SOURCE_KIND as MAIL_SOURCE_KIND } from "@exodus/contracts/observation";
import {
  selectObservationSubscriptions,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AutomationExecutorKind } from "@exodus/contracts/automation";
import type {
  ExternalAccountPublic,
  ObservationRule,
  ObservationSourceCatalogEntry,
  ObservationSourceKind,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type {
  BotId,
  ConversationId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useState, type FormEvent } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { WarningCircle } from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Spinner } from "~/ui/layout/spinner";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import type { AutomationKind, PageProposal } from "../automationTypes";
import {
  PageRepairChoices,
  PublicFeedPermission,
  type FeedMainRequest,
} from "../PublicFeedPermission";
import { AutomationEditorTriggerFields, EditorSelectRow } from "./AutomationEditorTriggerFields";
import { forgeSourceKind } from "@exodus/contracts/observation";
import {
  SENTINEL_NEW_TRIGGER,
  SENTINEL_NONE,
  inferSchedulePreset,
  submitConnectedAutomationEditor,
  type AutomationEditorRecovery,
} from "./automationEditorSubmit";
import {
  formatSubscriptionScheduleLabel,
  selectActiveAutomationBots,
  selectAutomationReportTargets,
  type AutomationBotOption,
  type AutomationCommandOutcome,
  type AutomationProjectOption,
  type AutomationReportTargetOption,
} from "./automationProjection";
import { useConnectedAutomationRuntime } from "./useAutomationRuntime";
import {
  useObservationExternalAccounts,
  useObservationSourceCatalog,
} from "~/domains/environment/observation/observationQueries";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { primaryServerSettingsAtom } from "~/environments/server";
import {
  draftFromSubscription,
  isCalDavDraft,
  isGoogleCalendarDraft,
  listEditorSourceKinds,
  WORKSPACE_FILES_SOURCE_KIND,
  type SubscriptionSourceDraft,
} from "../sources/subscriptionSourceConfig";
import "../automation.css";

export {
  submitConnectedAutomationEditor,
  type ConnectedAutomationEditorSubmitInput,
} from "./automationEditorSubmit";

export interface ConnectedAutomationEditorModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly defaultKind?: AutomationKind | undefined;
  readonly initialFeedUrl?: string | undefined;
  readonly initialPageProposal?: PageProposal | undefined;
  readonly listener?: ObservationSubscription | undefined;
  readonly hideWorkspaceFiles?: boolean | undefined;
  readonly defaultResponsibleBotId?: BotId | null | undefined;
  readonly defaultProjectId?: ProjectId | null | undefined;
  readonly editingRuleId?: ObservationRuleId | null | undefined;
  readonly editingSubscriptionId?: ObservationSubscriptionId | null | undefined;
  readonly onSaved?: ((outcome: AutomationCommandOutcome) => void) | undefined;
  readonly domainState?: DomainProjectionState | undefined;
  readonly observationState?: ObservationProjectionState | undefined;
  readonly projects?: ReadonlyArray<AutomationProjectOption> | undefined;
  readonly dispatchCommand?: ((envelope: CommandEnvelope) => Promise<unknown>) | undefined;
  readonly sourceCatalog?: readonly ObservationSourceCatalogEntry[] | null | undefined;
  readonly externalAccounts?: readonly ExternalAccountPublic[] | undefined;
  readonly secretSources?: readonly SecretRequestSource[] | undefined;
}

interface EditorFormBodyProps {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly activeBots: ReadonlyArray<AutomationBotOption>;
  readonly reportTargets: ReadonlyArray<AutomationReportTargetOption>;
  readonly projects: ReadonlyArray<AutomationProjectOption>;
  readonly sourceCatalog: readonly ObservationSourceCatalogEntry[] | null;
  readonly externalAccountsOverride?: readonly ExternalAccountPublic[] | undefined;
  readonly secretSourcesOverride?: readonly SecretRequestSource[] | undefined;
  readonly catalogStatus: "idle" | "loading" | "ready" | "error" | "unavailable";
  readonly editingRule: ObservationRule | null;
  readonly editingSubscription: ObservationSubscription | null;
  readonly defaultKind: AutomationKind;
  readonly initialFeedUrl: string | undefined;
  readonly initialPageProposal: PageProposal | undefined;
  readonly onChooseRepair: (id: ObservationSubscriptionId) => void;
  readonly listener: ObservationSubscription | undefined;
  readonly defaultResponsibleBotId: BotId | null;
  readonly defaultProjectId: ProjectId | null;
  readonly syncing?: boolean | undefined;
  readonly dispatchCommand: (envelope: CommandEnvelope) => Promise<unknown>;
  readonly onCancel: () => void;
  readonly onSaved: (outcome: AutomationCommandOutcome) => void;
}

async function saveAutomation(
  input: Parameters<typeof submitConnectedAutomationEditor>[0],
  onSaved: EditorFormBodyProps["onSaved"],
  setErrorMessage: (message: string | null) => void,
  setSubmitting: (submitting: boolean) => void,
) {
  setErrorMessage(null);
  setSubmitting(true);
  try {
    const outcome = await submitConnectedAutomationEditor(input);
    if (outcome.kind === "accepted") onSaved(outcome);
    else setErrorMessage(outcome.message);
  } finally {
    setSubmitting(false);
  }
}

const decodeParams = Schema.decodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
function AutomationEditorFormBody({
  domainState,
  observationState,
  activeBots,
  reportTargets,
  projects,
  sourceCatalog,
  catalogStatus,
  externalAccountsOverride,
  secretSourcesOverride,
  editingRule: initialRule,
  editingSubscription: initialSubscription,
  defaultKind,
  initialFeedUrl,
  initialPageProposal,
  onChooseRepair,
  listener,
  defaultResponsibleBotId,
  defaultProjectId,
  syncing = false,
  dispatchCommand,
  onCancel,
  onSaved,
}: EditorFormBodyProps) {
  const t = useMessages();
  // A live refresh must neither reset the draft nor advance its expectedVersion.
  const [editingRule] = useState(initialRule);
  const [editingSubscription] = useState(initialSubscription);
  const [recovery, setRecovery] = useState<AutomationEditorRecovery>();
  const subscriptions = selectObservationSubscriptions(observationState).filter(
    (s) => s.status !== "deleted" && s.status !== "revoked",
  );
  const confirmed = recovery?.subscription;
  if (confirmed && !observationState.subscriptions[confirmed.subscriptionId])
    subscriptions.push(confirmed);
  const rooms = Object.values(domainState.rooms);

  const [mode, setMode] = useState<AutomationKind>(
    editingSubscription ? "subscription" : defaultKind,
  );
  const [title, setTitle] = useState(editingRule?.action.subject ?? "");
  const [executorKind, setExecutorKind] = useState<AutomationExecutorKind>(
    editingRule?.executorKind ?? "bot_worker",
  );
  const [responsibleBotId, setResponsibleBotId] = useState<BotId | null>(
    editingRule !== null
      ? editingRule.responsibleBotId
      : (defaultResponsibleBotId ?? activeBots[0]?.id ?? null),
  );
  const [workflow, setWorkflow] = useState<{ name: string; version: number } | null>(
    editingRule?.workflowName && editingRule.action.workflowVersion
      ? { name: editingRule.workflowName, version: editingRule.action.workflowVersion }
      : null,
  );
  const host = usePrimaryEnvironmentId();
  const matter = useRuleMatter(host, mode === "rule", editingRule?.action.matterId);
  const { enabled: available } = useViewAvailability("workflow");
  const needsWorkflow =
    mode === "rule" && executorKind === "deterministic_workflow" && !editingRule;
  const live = useEnvironmentQuery(
    host && available && needsWorkflow
      ? serverEnvironment.workflowsLive({ environmentId: host, input: {} })
      : null,
    t,
  );
  const choices = live.isSuccess
    ? (live.data?.workflows.flatMap(
        (item) => item.automationVersions?.map((version) => ({ name: item.name, version })) ?? [],
      ) ?? [])
    : [];
  const versionKey = (item: { name: string; version: number }) => item.name + "@" + item.version;
  const selected =
    workflow && (editingRule || choices.some((item) => versionKey(item) === versionKey(workflow)))
      ? workflow
      : null;
  const [params, setParams] = useState(JSON.stringify(editingRule?.action.params ?? {}));
  const [subscriptionSelection, setSubscriptionSelection] = useState<string>(
    listener?.subscriptionId ??
      editingRule?.subscriptionId ??
      (initialFeedUrl ? SENTINEL_NEW_TRIGGER : subscriptions[0]?.subscriptionId) ??
      SENTINEL_NEW_TRIGGER,
  );
  const [reportTargetId, setReportTargetId] = useState<string>(
    editingRule?.action.reportTargetConversationId ??
      editingRule?.reportTargetConversationId ??
      SENTINEL_NONE,
  );
  const [sourceKind, setSourceKind] = useState<ObservationSourceKind>(
    editingSubscription?.sourceKind ?? (initialFeedUrl ? "external.news" : "builtin.schedule"),
  );
  const [targetKey, setTargetKey] = useState(editingSubscription?.targetKey ?? "");
  const [ownerKind, setOwnerKind] = useState<ObservationSubscription["ownerKind"]>(
    editingSubscription?.ownerKind ?? (defaultProjectId ? "project" : "user_private"),
  );
  const [projectId, setProjectId] = useState<string>(
    editingSubscription?.projectId ?? defaultProjectId ?? projects[0]?.id ?? SENTINEL_NONE,
  );
  const [roomId, setRoomId] = useState<string>(rooms[0]?.roomId ?? SENTINEL_NONE);
  const [schedule, setSchedule] = useState(() => ({
    sourceKind,
    preset: inferSchedulePreset(editingSubscription),
  }));
  const [sourceDraft, setSourceDraft] = useState<SubscriptionSourceDraft>(() => ({
    ...draftFromSubscription(editingSubscription),
    ...(initialFeedUrl && !editingSubscription && { feedUrl: initialFeedUrl }),
    ...(initialPageProposal &&
      "titleIncludes" in initialPageProposal && {
        titleIncludes: initialPageProposal.titleIncludes,
      }),
    pageProposal: initialPageProposal,
  }));
  const [submitting, setSubmitting] = useState(false);
  const [feedRequest, setFeedRequest] = useState<FeedMainRequest>();
  const [previewInput, setPreviewInput] = useState("");
  function invalidateSourcePreview() {
    setSourceDraft((current) => ({
      ...current,
      news: null,
      forge: null,
      pageProposal: undefined,
      pageSelection: undefined,
    }));
  }
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isEditing = editingRule !== null || editingSubscription !== null;
  const sourceKindOptions = editingSubscription
    ? [editingSubscription.sourceKind]
    : listEditorSourceKinds(sourceCatalog);
  const effectiveSourceKind =
    initialFeedUrl || sourceKindOptions.includes(sourceKind)
      ? sourceKind
      : (sourceKindOptions[0] ?? sourceKind);
  const schedulePreset = schedule.sourceKind === effectiveSourceKind ? schedule.preset : "none";
  const effectiveOwner =
    !editingSubscription && forgeSourceKind(effectiveSourceKind) ? "project" : ownerKind;
  const showTriggerBuilder =
    mode === "subscription" ||
    (mode === "rule" && !editingRule && subscriptionSelection === SENTINEL_NEW_TRIGGER);
  const loadedExternalAccounts = useObservationExternalAccounts(
    showTriggerBuilder &&
      externalAccountsOverride === undefined &&
      (effectiveSourceKind === MAIL_SOURCE_KIND ||
        isGoogleCalendarDraft(effectiveSourceKind, sourceDraft)),
  );
  const externalAccounts = externalAccountsOverride ?? loadedExternalAccounts.accounts;
  const { secretProviders } = useAtomValue(primaryServerSettingsAtom);
  const calDav = isCalDavDraft(effectiveSourceKind, sourceDraft);
  const secretSources = calDav
    ? (secretSourcesOverride ?? configuredSecretSources(secretProviders, t))
    : [];
  const showReadOnlyCalDav = calDav && editingSubscription !== null;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || syncing || showReadOnlyCalDav || feedRequest) return;
    if (matter.unavailable && !recovery?.pending) return;
    let input;
    if (mode === "rule" && executorKind === "deterministic_workflow") {
      try {
        input = decodeParams(params);
      } catch {
        setErrorMessage(t(msg("Enter a JSON object for workflow inputs.")));
        return;
      }
    }
    void saveAutomation(
      {
        domainState,
        observationState,
        dispatchCommand,
        canAssignMatter: matter.canAssign,
        recovery,
        onRecoveryChange(next) {
          setRecovery(next);
          if (next?.subscription && mode === "rule")
            setSubscriptionSelection(next.subscription.subscriptionId);
        },
        values: {
          mode,
          editingRule,
          matterId: mode === "rule" ? matter.id : null,
          editingSubscription,
          title,
          executorKind,
          responsibleBotId,
          params: input,
          workflowName: selected?.name,
          workflowVersion: selected?.version,
          reportTargetConversationId:
            reportTargetId === SENTINEL_NONE ? null : (reportTargetId as ConversationId),
          subscriptionSelection,
          ...(listener ? { grantId: null } : {}),
          sourceKind: effectiveSourceKind,
          targetKey,
          sourceCatalog,
          sourceDraft,
          externalAccounts,
          secretSources,
          ownerKind: effectiveOwner,
          projectId: projectId === SENTINEL_NONE ? null : (projectId as ProjectId),
          roomId: roomId === SENTINEL_NONE ? null : (roomId as RoomId),
          schedulePreset,
        },
      },
      onSaved,
      setErrorMessage,
      setSubmitting,
    );
  }

  return (
    <form onSubmit={handleSubmit}>
      <DialogPanel>
        <div data-slot="automation-editor-body">
          {syncing ? (
            <p role="status" className="text-xs text-(--ex-text-muted)">
              <T>Syncing latest permissions and automations…</T>
            </p>
          ) : null}
          {errorMessage ? (
            <Alert variant="error" data-testid="automation-editor-error">
              <WarningCircle size={15} />
              <AlertTitle>
                <T>Could not save automation</T>
              </AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}

          <div className="contents" inert={Boolean(submitting || recovery?.pending || feedRequest)}>
            {sourceDraft.pageProposal && !isEditing && initialFeedUrl && (
              <PageRepairChoices
                feedUrl={initialFeedUrl}
                subscriptions={subscriptions}
                disabled={submitting || syncing}
                onChoose={onChooseRepair}
              />
            )}
            {!isEditing && !listener && !initialPageProposal && !confirmed ? (
              <FormRow
                label={<T>Kind</T>}
                control={
                  <SegmentedControl
                    ariaLabel={t(msg("Automation kind"))}
                    value={mode}
                    onValueChange={(next) => {
                      setMode(next);
                      setErrorMessage(null);
                    }}
                    items={[
                      { id: "rule", label: t(msg("Automation rule")) },
                      { id: "subscription", label: t(msg("Subscription")) },
                    ]}
                    size="sm"
                  />
                }
              />
            ) : null}

            {listener && (
              <p className="text-xs text-(--ex-text-muted)">
                <T>
                  This listener stays in Activity. A Worker needs project access and a separate
                  automation grant. Choose a conversation only if you want a report there.
                </T>
              </p>
            )}
            {mode === "rule" ? (
              <>
                <FormRow
                  label={<T>Name</T>}
                  htmlFor="connected-automation-title"
                  control={
                    <Input
                      id="connected-automation-title"
                      size="sm"
                      value={title}
                      onValueChange={setTitle}
                      placeholder={t(msg("Daily pull request triage"))}
                      disabled={submitting}
                    />
                  }
                />

                {!editingRule && !listener ? (
                  <FormRow
                    label={<T>Execution</T>}
                    control={
                      <SegmentedControl
                        ariaLabel={t(msg("Execution mode"))}
                        value={executorKind}
                        onValueChange={(next) => {
                          setExecutorKind(next);
                          setErrorMessage(null);
                        }}
                        items={[
                          { id: "bot_worker", label: t(msg("Model-backed Bot")) },
                          { id: "deterministic_workflow", label: t(msg("Deterministic")) },
                        ]}
                        size="sm"
                      />
                    }
                  />
                ) : null}

                <EditorSelectRow
                  label={<T>Responsible Bot</T>}
                  ariaLabel={t(msg("Responsible Bot"))}
                  value={responsibleBotId ?? SENTINEL_NONE}
                  onValueChange={(next) => {
                    if (effectiveOwner === "bot_private") invalidateSourcePreview();
                    setResponsibleBotId(next === SENTINEL_NONE ? null : (next as BotId));
                    setErrorMessage(null);
                  }}
                  items={[
                    { value: SENTINEL_NONE, label: t(msg("Select an active Bot")) },
                    ...activeBots.map((bot) => ({ value: bot.id, label: bot.name })),
                  ]}
                  disabled={submitting || editingRule !== null}
                />
                {executorKind === "deterministic_workflow" && (
                  <>
                    <p className="text-xs text-(color:--ex-text-muted)">
                      <T>The Bot supplies access permissions. These steps run without a model.</T>
                    </p>
                    {editingRule && workflow ? (
                      <p>{versionKey(workflow)}</p>
                    ) : !available ? (
                      <T>Enable Workflows in the view catalog to use this section.</T>
                    ) : live.error ? (
                      <p role="alert">{live.error}</p>
                    ) : (
                      <EditorSelectRow
                        label={<T>Workflow</T>}
                        ariaLabel={t(msg("Workflow"))}
                        disabled={submitting || !choices.length}
                        value={selected ? versionKey(selected) : SENTINEL_NONE}
                        items={[
                          {
                            value: SENTINEL_NONE,
                            label:
                              live.isSuccess && !choices.length
                                ? t(msg("No deterministic workflows are registered."))
                                : t(msg("Choose a registered workflow version.")),
                          },
                          ...choices.map((item) => ({
                            value: versionKey(item),
                            label: versionKey(item),
                          })),
                        ]}
                        onValueChange={(value) =>
                          setWorkflow(choices.find((item) => versionKey(item) === value) ?? null)
                        }
                      />
                    )}
                    <label>
                      <T>Workflow input JSON</T>
                      <Textarea
                        disabled={submitting || editingRule !== null}
                        value={params}
                        onChange={(e) => setParams(e.target.value)}
                      />
                    </label>
                  </>
                )}

                {!editingRule && !listener && !initialFeedUrl ? (
                  <EditorSelectRow
                    label={<T>Trigger source</T>}
                    ariaLabel={t(msg("Trigger source"))}
                    value={subscriptionSelection}
                    onValueChange={setSubscriptionSelection}
                    items={[
                      ...subscriptions.map((sub) => ({
                        value: sub.subscriptionId,
                        label: `${sub.targetKey} (${formatSubscriptionScheduleLabel(sub, t)})`,
                      })),
                      {
                        value: SENTINEL_NEW_TRIGGER,
                        label: t(msg("+ Create new trigger subscription")),
                      },
                    ]}
                    disabled={submitting}
                  />
                ) : null}

                <FormRow
                  label={<T>Primary matter</T>}
                  description={
                    <T>
                      Only new work is linked. Sharing source data and approving actions and costs
                      require separate permissions.
                    </T>
                  }
                  control={<RuleMatterField matter={matter} busy={submitting} />}
                />
                <EditorSelectRow
                  label={<T>Report target</T>}
                  description={<T>Send reports only to the selected conversation.</T>}
                  ariaLabel={t(msg("Report delivery target"))}
                  value={reportTargetId}
                  onValueChange={setReportTargetId}
                  items={[
                    { value: SENTINEL_NONE, label: t(msg("No report delivery target")) },
                    ...reportTargets.map((target) => ({
                      value: target.conversationId,
                      label: target.label,
                    })),
                  ]}
                  disabled={submitting}
                />
              </>
            ) : null}

            {showTriggerBuilder ? (
              <AutomationEditorTriggerFields
                key={
                  effectiveSourceKind === "external.news"
                    ? JSON.stringify([
                        effectiveOwner,
                        projectId,
                        roomId,
                        effectiveOwner === "bot_private" ? responsibleBotId : null,
                      ])
                    : effectiveSourceKind
                }
                editingSubscription={editingSubscription}
                sourceKind={effectiveSourceKind}
                onSourceKindChange={(next) => {
                  if (next !== effectiveSourceKind) {
                    setSchedule({ sourceKind: next, preset: "none" });
                    setSourceDraft((current) => ({
                      ...current,
                      registryValues: {},
                      calDavProviderId: "",
                      calDavReferenceText: "",
                    }));
                    invalidateSourcePreview();
                    if (next === "external.news" || next === "builtin.host-perception")
                      setOwnerKind("user_private");
                  }
                  setSourceKind(next);
                }}
                sourceCatalog={sourceCatalog}
                catalogStatus={catalogStatus}
                externalAccounts={externalAccounts}
                secretSources={secretSources}
                accountStatus={
                  externalAccountsOverride === undefined ? loadedExternalAccounts.status : "ready"
                }
                draft={sourceDraft}
                onDraftChange={(patch) => {
                  // Keep the address the user previewed before discovery replaces it with a candidate.
                  if (patch.news) setPreviewInput(sourceDraft.feedUrl.trim());
                  setSourceDraft((current) => ({ ...current, ...patch }));
                }}
                targetKey={targetKey}
                onTargetKeyChange={setTargetKey}
                schedulePreset={schedulePreset}
                onSchedulePresetChange={(preset) =>
                  setSchedule({ sourceKind: effectiveSourceKind, preset })
                }
                ownerKind={effectiveOwner}
                onOwnerKindChange={(owner) => {
                  invalidateSourcePreview();
                  setOwnerKind(owner);
                }}
                projectId={projectId}
                onProjectIdChange={(id) => {
                  invalidateSourcePreview();
                  setProjectId(id);
                }}
                roomId={roomId}
                onRoomIdChange={(id) => {
                  invalidateSourcePreview();
                  setRoomId(id);
                }}
                projects={projects}
                domainState={domainState}
                disabled={submitting}
              />
            ) : null}
          </div>
          {feedRequest ||
          (mode === "subscription" &&
            (!isEditing || sourceDraft.pageSelection) &&
            !listener &&
            effectiveOwner === "user_private" &&
            effectiveSourceKind === "external.news") ? (
            <PublicFeedPermission
              domainState={domainState}
              key={sourceDraft.pageSelection ? "proposal" : "permission"}
              bots={activeBots}
              news={recovery?.pending ? null : sourceDraft.news}
              pageSelection={sourceDraft.pageSelection}
              previewInput={sourceDraft.pageSelection ? sourceDraft.feedUrl.trim() : previewInput}
              disabled={Boolean(submitting || syncing || recovery?.pending)}
              dispatchCommand={dispatchCommand}
              request={feedRequest}
              onRequestChange={setFeedRequest}
            />
          ) : null}
        </div>
      </DialogPanel>

      <DialogFooter>
        <Button
          type="button"
          variant="ghost-muted"
          size="sm"
          onClick={onCancel}
          disabled={submitting}
        >
          {showReadOnlyCalDav || feedRequest ? <T>Close</T> : <T>Cancel</T>}
        </Button>
        {!showReadOnlyCalDav && !feedRequest ? (
          <Button
            type="submit"
            variant="default"
            size="sm"
            disabled={
              submitting ||
              syncing ||
              (!recovery?.pending && (matter.unavailable || (needsWorkflow && !selected)))
            }
          >
            {submitting ? <Spinner size="xs" /> : null}
            {recovery?.pending ? (
              <T>Retry</T>
            ) : isEditing ? (
              <T>Save changes</T>
            ) : listener ? (
              <T>Request approval</T>
            ) : (
              <T>Create</T>
            )}
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

export function ConnectedAutomationEditorModal({
  open,
  onOpenChange,
  defaultKind = "rule",
  initialFeedUrl,
  initialPageProposal,
  listener,
  hideWorkspaceFiles = false,
  defaultResponsibleBotId = null,
  defaultProjectId = null,
  editingRuleId = null,
  editingSubscriptionId: requestedSubscriptionId = null,
  onSaved,
  domainState: domainOverride,
  observationState: observationOverride,
  projects: projectsOverride,
  dispatchCommand: dispatchOverride,
  sourceCatalog: sourceCatalogOverride,
  externalAccounts: externalAccountsOverride,
  secretSources: secretSourcesOverride,
}: ConnectedAutomationEditorModalProps) {
  const environmentId = usePrimaryEnvironmentId();
  const loadedCatalog = useObservationSourceCatalog(open && sourceCatalogOverride === undefined);
  const unfilteredSources =
    sourceCatalogOverride === undefined ? loadedCatalog.sources : sourceCatalogOverride;
  const sourceCatalog = hideWorkspaceFiles
    ? (unfilteredSources?.filter((source) => source.kind !== WORKSPACE_FILES_SOURCE_KIND) ?? null)
    : unfilteredSources;
  const catalogStatus =
    sourceCatalogOverride === undefined
      ? loadedCatalog.status
      : sourceCatalog === null
        ? "unavailable"
        : "ready";
  const runtime = useConnectedAutomationRuntime({
    domainState: domainOverride,
    observationState: observationOverride,
    projects: projectsOverride,
    dispatchCommand: dispatchOverride,
  });

  const editingRule = editingRuleId
    ? (runtime.observationState.rules[editingRuleId] ?? null)
    : null;
  const [repairId, setRepairId] = useState<ObservationSubscriptionId | null>(null);
  const editingSubscriptionId = initialPageProposal ? repairId : requestedSubscriptionId;
  const editingSubscription = editingSubscriptionId
    ? (runtime.observationState.subscriptions[editingSubscriptionId] ?? null)
    : null;
  const sessionKey = JSON.stringify([
    environmentId,
    editingRuleId,
    editingSubscriptionId,
    defaultKind,
    defaultResponsibleBotId,
    initialFeedUrl,
    initialPageProposal,
  ]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-ex-glass="dropdown" data-automation-editor="">
        <DialogHeader>
          <DialogTitle>
            {editingRule || editingSubscription ? <T>Edit automation</T> : <T>New automation</T>}
          </DialogTitle>
        </DialogHeader>

        {open &&
        (!editingRuleId || editingRule) &&
        (!editingSubscriptionId || editingSubscription) ? (
          <AutomationEditorFormBody
            key={sessionKey}
            domainState={runtime.domainState}
            observationState={runtime.observationState}
            activeBots={selectActiveAutomationBots(runtime.domainState).filter(
              (bot) =>
                !listener ||
                Object.values(runtime.domainState.grants).some(
                  (grant) =>
                    grant.botId === bot.id &&
                    grant.projectId === listener.projectId &&
                    grant.status === "active",
                ),
            )}
            reportTargets={selectAutomationReportTargets(runtime.domainState)}
            projects={runtime.projects}
            sourceCatalog={sourceCatalog}
            catalogStatus={catalogStatus}
            externalAccountsOverride={externalAccountsOverride}
            secretSourcesOverride={secretSourcesOverride}
            editingRule={editingRule}
            editingSubscription={editingSubscription}
            defaultKind={initialFeedUrl ? "subscription" : defaultKind}
            initialFeedUrl={initialFeedUrl}
            initialPageProposal={initialPageProposal}
            onChooseRepair={setRepairId}
            listener={listener}
            defaultResponsibleBotId={defaultResponsibleBotId}
            defaultProjectId={listener?.projectId ?? defaultProjectId}
            syncing={runtime.liveStatus === "syncing"}
            dispatchCommand={runtime.dispatchCommand}
            onCancel={() => onOpenChange(false)}
            onSaved={(outcome) => {
              onSaved?.(outcome);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
