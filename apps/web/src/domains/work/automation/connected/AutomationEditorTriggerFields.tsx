import type { SecretRequestSource } from "@exodus/client-runtime/access";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ExternalAccountPublic,
  ForgeSourceRequest,
  ForgeSourceResponse,
  ObservationSourceCatalogEntry,
  ObservationSourceKind,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useForgeSourceQuery } from "~/domains/environment/observation/observationQueries";
import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { EditorSelectRow } from "../sources/automationEditorControls";
import { SENTINEL_NONE, type SchedulePreset } from "./automationEditorSubmit";
import { forgeSourceKind } from "@exodus/contracts/observation";
import { formatSourceKindLabel, type AutomationProjectOption } from "./automationProjection";
import { SubscriptionSourceFields } from "../sources/SubscriptionSourceFields";
import {
  forgePrepareRequest,
  isCalDavDraft,
  isGoogleCalendarDraft,
  listEditorSourceKinds,
  sourceFormPosture,
  type SubscriptionSourceDraft,
} from "../sources/subscriptionSourceConfig";

export { EditorSelectRow, type EditorSelectOption } from "../sources/automationEditorControls";

export function AutomationEditorTriggerFields({
  editingSubscription,
  sourceKind,
  onSourceKindChange,
  sourceCatalog,
  catalogStatus,
  accountStatus,
  externalAccounts,
  secretSources,
  draft,
  onDraftChange,
  targetKey,
  onTargetKeyChange,
  schedulePreset,
  onSchedulePresetChange,
  ownerKind,
  onOwnerKindChange,
  projectId,
  onProjectIdChange,
  roomId,
  onRoomIdChange,
  projects,
  domainState,
  disabled,
}: {
  readonly editingSubscription: ObservationSubscription | null;
  readonly sourceKind: ObservationSourceKind;
  readonly onSourceKindChange: (next: ObservationSourceKind) => void;
  readonly sourceCatalog: readonly ObservationSourceCatalogEntry[] | null;
  readonly catalogStatus: "idle" | "loading" | "ready" | "error" | "unavailable";
  readonly externalAccounts: readonly ExternalAccountPublic[];
  readonly secretSources: readonly SecretRequestSource[];
  readonly accountStatus: "idle" | "loading" | "ready" | "error" | "unavailable";
  readonly draft: SubscriptionSourceDraft;
  readonly onDraftChange: (patch: Partial<SubscriptionSourceDraft>) => void;
  readonly targetKey: string;
  readonly onTargetKeyChange: (next: string) => void;
  readonly schedulePreset: SchedulePreset;
  readonly onSchedulePresetChange: (next: SchedulePreset) => void;
  readonly ownerKind: ObservationSubscription["ownerKind"];
  readonly onOwnerKindChange: (next: ObservationSubscription["ownerKind"]) => void;
  readonly projectId: string;
  readonly onProjectIdChange: (next: string) => void;
  readonly roomId: string;
  readonly onRoomIdChange: (next: string) => void;
  readonly projects: ReadonlyArray<AutomationProjectOption>;
  readonly domainState: DomainProjectionState;
  readonly disabled: boolean;
}) {
  const t = useMessages();
  const rooms = Object.values(domainState.rooms);
  const sourceKinds = editingSubscription
    ? [editingSubscription.sourceKind]
    : listEditorSourceKinds(sourceCatalog);
  const posture = sourceFormPosture(sourceKind, sourceCatalog);
  const catalogEntry = sourceCatalog?.find((entry) => entry.kind === sourceKind) ?? null;
  const legacyTarget = posture === "legacy";
  const forge = forgeSourceKind(sourceKind);
  const privateSource =
    posture === "mail" ||
    (posture === "registry" &&
      (isGoogleCalendarDraft(sourceKind, draft) || isCalDavDraft(sourceKind, draft)));

  return (
    <>
      {catalogStatus === "loading" ? (
        <p role="status">
          <T>Loading the source catalog.</T>
        </p>
      ) : null}
      {catalogStatus === "error" ? (
        <p role="status">
          <T>The source catalog did not load. File and news subscriptions stay hidden.</T>
        </p>
      ) : null}
      {!editingSubscription ? (
        <EditorSelectRow
          label={<T>Source kind</T>}
          ariaLabel={t(msg("Source kind"))}
          value={sourceKind}
          onValueChange={(next) => onSourceKindChange(next as ObservationSourceKind)}
          items={sourceKinds.map((kind) => ({
            value: kind,
            label: formatSourceKindLabel(kind, t),
          }))}
          disabled={disabled}
        />
      ) : null}

      {posture === "forge" && forge ? (
        <ForgeSubscriptionFields
          key={`${forge}:${projectId}:${editingSubscription?.version ?? "new"}`}
          kind={forge}
          projectId={
            editingSubscription
              ? editingSubscription.projectId
              : (projects.find((p) => p.id === projectId)?.id ?? null)
          }
          editing={editingSubscription}
          checked={draft.forge}
          onDraftChange={onDraftChange}
          disabled={disabled}
        />
      ) : (
        <SubscriptionSourceFields
          posture={posture}
          draft={draft}
          onDraftChange={onDraftChange}
          projects={projects}
          showWatchProject={ownerKind !== "project"}
          catalogEntry={catalogEntry}
          accountStatus={accountStatus}
          externalAccounts={externalAccounts}
          secretSources={secretSources}
          editingSubscription={editingSubscription}
          readOnlyIdentity={editingSubscription !== null}
          disabled={disabled}
        />
      )}

      {legacyTarget ? (
        <FormRow
          label={<T>Target key</T>}
          htmlFor="connected-subscription-target"
          control={
            <Input
              id="connected-subscription-target"
              size="sm"
              value={targetKey}
              onValueChange={onTargetKeyChange}
              disabled={disabled}
            />
          }
        />
      ) : null}

      {legacyTarget || (posture === "registry" && !privateSource) ? (
        <EditorSelectRow
          label={<T>Schedule</T>}
          ariaLabel={t(msg("Subscription schedule"))}
          value={schedulePreset}
          onValueChange={(next) => onSchedulePresetChange(next as SchedulePreset)}
          items={[
            { value: "weekdays_0900", label: t(msg("Weekdays 09:00")) },
            { value: "daily_0900", label: t(msg("Daily 09:00")) },
            { value: "interval_15m", label: t(msg("Every 15 minutes")) },
            { value: "interval_1h", label: t(msg("Every hour")) },
            { value: "webhook", label: t(msg("Webhook push")) },
            { value: "none", label: t(msg("Event stream only")) },
          ]}
          disabled={disabled}
        />
      ) : null}

      {!editingSubscription && !privateSource && !forge ? (
        <EditorSelectRow
          label={<T>Visibility</T>}
          description={
            ownerKind === "user_private" ? (
              <T>Personal sources stay private until you grant disclosure to a Bot.</T>
            ) : undefined
          }
          ariaLabel={t(msg("Subscription scope"))}
          value={ownerKind}
          onValueChange={(next) => onOwnerKindChange(next as ObservationSubscription["ownerKind"])}
          items={[
            { value: "user_private", label: t(msg("Personal (disclosure gated)")) },
            { value: "project", label: t(msg("Project workspace")) },
            { value: "bot_private", label: t(msg("Bot private")) },
            { value: "room", label: t(msg("Shared room")) },
          ]}
          disabled={disabled}
        />
      ) : null}

      {!editingSubscription && !privateSource && ownerKind === "project" ? (
        <EditorSelectRow
          label={<T>Project</T>}
          ariaLabel={t(msg("Project scope"))}
          value={projectId}
          onValueChange={onProjectIdChange}
          items={[
            { value: SENTINEL_NONE, label: t(msg("Select project")) },
            ...projects.map((p) => ({ value: p.id, label: p.title })),
          ]}
          disabled={disabled}
        />
      ) : null}

      {!editingSubscription && !privateSource && !forge && ownerKind === "room" ? (
        <EditorSelectRow
          label={<T>Room</T>}
          ariaLabel={t(msg("Room scope"))}
          value={roomId}
          onValueChange={onRoomIdChange}
          items={[
            { value: SENTINEL_NONE, label: t(msg("Select room")) },
            ...rooms.map((r) => ({ value: r.roomId, label: r.name })),
          ]}
          disabled={disabled}
        />
      ) : null}
    </>
  );
}

type CheckedForgeSource = NonNullable<SubscriptionSourceDraft["forge"]>;

function ForgeSubscriptionFields({
  kind,
  projectId,
  editing,
  checked,
  onDraftChange,
  disabled,
}: {
  readonly kind: CheckedForgeSource["sourceKind"];
  readonly projectId: ProjectId | null;
  readonly editing: ObservationSubscription | null;
  readonly checked: CheckedForgeSource | null;
  readonly onDraftChange: (patch: Partial<SubscriptionSourceDraft>) => void;
  readonly disabled: boolean;
}) {
  const query = useForgeSourceQuery();
  const [config, setConfig] = useState<CheckedForgeSource["config"]>(checked?.config ?? {});
  const [status, setStatus] = useState<ForgeSourceResponse["status"] | "loading" | "stored" | null>(
    editing ? "loading" : null,
  );
  const request = useRef<AbortController | null>(null);
  function check(input: ForgeSourceRequest) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    void query(input, controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      request.current = null;
      if (
        response.status !== "ready" ||
        response.projectId !== projectId ||
        response.sourceKind !== kind
      ) {
        onDraftChange({ forge: null });
        setStatus(response.status === "ready" ? "invalid" : response.status);
        return;
      }
      setStatus(input.kind === "stored" ? "stored" : "ready");
      setConfig(response.config);
      onDraftChange({ forge: response });
    });
  }
  const readStored = useEffectEvent(() => {
    if (!editing) return;
    check({
      kind: "stored",
      subscriptionId: editing.subscriptionId,
      version: editing.version,
    });
  });
  const subscriptionId = editing?.subscriptionId;
  const version = editing?.version;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- discard replies for an editor that changed project or subscription revision.
  useEffect(() => {
    if (subscriptionId && version) readStored();
    return () => {
      request.current?.abort();
    };
  }, [subscriptionId, version]);

  const fields =
    kind === "pull_request"
      ? [
          { name: "host", label: <T>Repository host</T>, placeholder: "github.com" },
          { name: "repository", label: <T>Repository</T>, placeholder: "org/app" },
          { name: "number", label: <T>Pull request number (optional)</T> },
        ]
      : [
          { name: "tracker", label: <T>Issue tracker</T>, placeholder: "github" },
          { name: "scope", label: <T>Tracker scope</T>, placeholder: "org/app" },
          { name: "issueKey", label: <T>Issue key (optional)</T> },
          { name: "host", label: <T>Tracker host (optional)</T> },
        ];
  const busy = disabled || status === "loading";
  return (
    <div data-slot="forge-subscription-fields">
      {fields.map(({ name, label, placeholder }) => (
        <FormRow
          key={name}
          label={label}
          htmlFor={`forge-${name}`}
          control={
            <Input
              id={`forge-${name}`}
              size="sm"
              type={name === "number" ? "number" : "text"}
              placeholder={placeholder}
              value={String(config[name] ?? "")}
              onValueChange={(value) => {
                request.current?.abort();
                setConfig({ ...config, [name]: value });
                setStatus(null);
                onDraftChange({ forge: null });
              }}
              disabled={busy}
            />
          }
        />
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy || !projectId}
        onClick={() => {
          if (!projectId) return;
          setStatus("loading");
          onDraftChange({ forge: null });
          check(forgePrepareRequest(projectId, kind, config));
        }}
      >
        <T>Check project binding</T>
      </Button>
      <p role="status">
        {!projectId ? (
          <T>Select a project for project-scoped subscriptions.</T>
        ) : status === "loading" ? (
          <T>Checking project settings…</T>
        ) : status === "stored" ? (
          <T>Saved settings loaded.</T>
        ) : status === "ready" ? (
          <T>Project binding checked.</T>
        ) : status === "invalid" ? (
          <T>Check the target and select a matching project binding.</T>
        ) : status === "restricted" ? (
          <T>You do not have access to this project binding.</T>
        ) : status === "unavailable" ? (
          <T>Project settings are unavailable. Try again.</T>
        ) : null}
      </p>
    </div>
  );
}
