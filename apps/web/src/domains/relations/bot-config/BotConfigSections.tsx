import { botAppearanceKey } from "@exodus/contracts/bot";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { CaretRight, WarningCircle } from "~/ui/icons";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";
import { OptionPicker } from "./CreateBotModal";
import { formatDeletionStepLabel } from "./botConfigAdapter";
import type {
  BotConfigModalProps,
  BotLifecycleHandoverProps,
  BotLifecycleHandoverSelection,
  PersonaDocument,
} from "./botConfigTypes";

export type BotModalSettingsProps = Omit<BotConfigModalProps, "open" | "onOpenChange">;

export function LoadingNote({ label }: { label: ReactNode }) {
  return (
    <div data-relation="skills-loading" aria-busy="true">
      <Spinner size="xs" tone="muted" />
      <span data-relation="relation-note">{label}</span>
    </div>
  );
}

export function PersonaSection({
  kind,
  onOpenHistory,
  document,
  readOnly = false,
  onResetPersona,
  onRevertPersona,
}: {
  kind: "self_agreement";
  onOpenHistory?: (() => void) | undefined;
  document: PersonaDocument;
  readOnly?: boolean;
} & Pick<BotModalSettingsProps, "onResetPersona" | "onRevertPersona">) {
  const [confirm, setConfirm] = useState(false);
  const gt = useGT();
  const description =
    document.revision === "0" || !document.revision
      ? gt("Not written yet")
      : gt("Revision {revision} · {updated}", {
          revision: document.revision,
          updated: document.updatedLabel,
        });
  return (
    <FormSection title={description}>
      <div data-relation="persona-body">{document.body || <T>Empty</T>}</div>
      <Collapsible
        onOpenChange={(open) => {
          if (open) onOpenHistory?.();
        }}
        defaultOpen={document.defaultHistoryOpen}
        data-relation="persona-history"
      >
        <CollapsibleTrigger>
          <CaretRight size={13} aria-hidden="true" />
          <T>Revision history</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div data-relation="persona-revisions">
            {document.history.length ? (
              document.history.map((rev) => (
                <Collapsible
                  key={rev.id}
                  defaultOpen={rev.defaultOpen}
                  onOpenChange={(isOpen) => {
                    if (isOpen && rev.content === undefined && !rev.contentLoading) {
                      document.onInspectHistoryEntry?.(rev.id);
                    }
                  }}
                >
                  <CollapsibleTrigger>
                    <CaretRight size={13} aria-hidden="true" />
                    {rev.label}
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    {rev.contentLoading ? (
                      <LoadingNote label={<T>Loading revision…</T>} />
                    ) : rev.contentError ? (
                      <p data-relation="relation-note">{rev.contentError}</p>
                    ) : rev.content === undefined || rev.content === null ? (
                      <p data-relation="relation-note">
                        <T>Revision content unavailable</T>
                      </p>
                    ) : (
                      <div data-relation="persona-body">{rev.content || <T>Empty</T>}</div>
                    )}
                  </CollapsiblePanel>
                </Collapsible>
              ))
            ) : !document.loadingHistory && !document.historyError ? (
              <p data-relation="relation-note">
                <T>No earlier revisions</T>
              </p>
            ) : null}
            {(document.historyError || document.loadingHistory || document.hasMoreHistory) && (
              <div data-relation="persona-history-footer">
                {document.historyError && (
                  <p data-relation="relation-note">{document.historyError}</p>
                )}
                {document.loadingHistory && (
                  <span data-relation="relation-note">
                    <T>Loading history…</T>
                  </span>
                )}
                {document.hasMoreHistory && document.onLoadMoreHistory && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    disabled={Boolean(document.loadingHistory)}
                    onClick={document.onLoadMoreHistory}
                  >
                    <T>Load older revisions</T>
                  </Button>
                )}
              </div>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
      <div data-relation="persona-actions">
        <Button
          variant="secondary"
          size="compact"
          disabled={readOnly || !document.hasPrevious}
          onClick={() => onRevertPersona(kind, document.revision)}
        >
          <T>Revert to previous</T>
        </Button>
        {confirm ? (
          <>
            <span>
              <T>Reset this document?</T>
            </span>
            <Button
              variant="destructive"
              size="compact"
              disabled={readOnly}
              onClick={() => {
                setConfirm(false);
                onResetPersona(kind, document.revision);
              }}
            >
              <T>Confirm reset</T>
            </Button>
            <Button size="compact" variant="ghost" onClick={() => setConfirm(false)}>
              <T>Cancel</T>
            </Button>
          </>
        ) : (
          <Button
            size="compact"
            variant="ghost"
            disabled={readOnly || !document.body}
            onClick={() => setConfirm(true)}
          >
            <T>Reset to empty</T>
          </Button>
        )}
      </div>
    </FormSection>
  );
}

function HandoverSection({
  blockers,
  mainSuccessorId,
  roomSuccessors,
  onMainChange,
  onRoomChange,
}: {
  blockers: BotLifecycleHandoverProps;
  mainSuccessorId: string | null;
  roomSuccessors: Readonly<Record<string, string | null>>;
  onMainChange: (id: string | null) => void;
  onRoomChange: (roomId: string, id: string | null) => void;
}) {
  const gt = useGT();
  const hasBlockers =
    blockers.loadingImpact ||
    Boolean(blockers.impactError) ||
    Boolean(blockers.returnsToOnboarding) ||
    blockers.requiresMainSuccessor ||
    blockers.coordinatorRooms.length > 0 ||
    (blockers.activeWorkItemCount ?? 0) > 0 ||
    (blockers.pendingRoomDeliveryCount ?? 0) > 0 ||
    (blockers.activeObservationRuleCount ?? 0) > 0 ||
    (blockers.exclusiveSubscriptionCount ?? 0) > 0;
  if (!hasBlockers) return null;

  return (
    <div data-relation="lifecycle-handover">
      {blockers.loadingImpact && <LoadingNote label={<T>Checking archive impact…</T>} />}
      {blockers.impactError && (
        <Alert variant="error">
          <WarningCircle size={16} aria-hidden="true" />
          <AlertDescription>{blockers.impactError}</AlertDescription>
        </Alert>
      )}
      {blockers.returnsToOnboarding && (
        <Alert variant="warning">
          <WarningCircle size={16} aria-hidden="true" />
          <AlertDescription>
            <T>
              This is the last active Bot. Archiving or deleting it returns Exodus to initial
              onboarding.
            </T>
          </AlertDescription>
        </Alert>
      )}
      {blockers.requiresMainSuccessor && (
        <OptionPicker
          label={gt("Main Bot successor")}
          options={blockers.candidateSuccessorBots}
          value={mainSuccessorId}
          onChange={onMainChange}
          emptyLabel={gt("Select successor Bot")}
        />
      )}
      {blockers.coordinatorRooms.map((room) =>
        room.candidateSuccessorBots.length > 0 ? (
          <OptionPicker
            key={room.roomId}
            label={gt("Coordinator for {room}", { room: room.roomName })}
            options={room.candidateSuccessorBots}
            value={roomSuccessors[room.roomId] ?? null}
            onChange={(next) => onRoomChange(room.roomId, next)}
            emptyLabel={gt("Select successor coordinator")}
          />
        ) : (
          <p key={room.roomId} data-relation="relation-note">
            {gt(
              "No other active member in {room}. Add another Bot to the Room before handing over coordinator.",
              { room: room.roomName },
            )}
          </p>
        ),
      )}
      {((blockers.activeWorkItemCount ?? 0) > 0 ||
        (blockers.pendingRoomDeliveryCount ?? 0) > 0) && (
        <p data-relation="relation-note">
          <T>
            Active work items or pending Room deliveries block archiving until they finish.
            Permanent deletion cancels them.
          </T>
        </p>
      )}
      {((blockers.activeObservationRuleCount ?? 0) > 0 ||
        (blockers.exclusiveSubscriptionCount ?? 0) > 0) && (
        <p data-relation="relation-note">
          {gt("Archiving pauses {rules} automation rules and {subs} exclusive subscriptions.", {
            rules: blockers.activeObservationRuleCount ?? 0,
            subs: blockers.exclusiveSubscriptionCount ?? 0,
          })}
        </p>
      )}
    </div>
  );
}

export function isPermanentDeleteConfirmDisabled(
  lifecycleBlockers: BotLifecycleHandoverProps | undefined,
  missingSuccessor: boolean,
): boolean {
  return Boolean(lifecycleBlockers?.loadingImpact) || missingSuccessor;
}

export function LifecycleSection({
  bot,
  occupiedLooks,
  automationsSlot,
  deletionImpact,
  lifecycleBlockers,
  onArchiveBot,
  onRestoreBot,
  onDeleteBot,
  onSetMainBot,
}: BotModalSettingsProps) {
  const [confirm, setConfirm] = useState(false);
  const [localMain, setLocalMain] = useState<string | null>(null);
  const [localRooms, setLocalRooms] = useState<Record<string, string | null>>({});

  const mainSuccessorId =
    lifecycleBlockers?.selectedMainSuccessorId !== undefined
      ? lifecycleBlockers.selectedMainSuccessorId
      : localMain;
  const roomSuccessors = lifecycleBlockers?.selectedRoomSuccessors ?? localRooms;
  const missingSuccessor = Boolean(
    (lifecycleBlockers?.requiresMainSuccessor && !mainSuccessorId) ||
    lifecycleBlockers?.coordinatorRooms.some((r) => !roomSuccessors[r.roomId]),
  );
  const hasWorkBlockers = Boolean(
    (lifecycleBlockers?.activeWorkItemCount ?? 0) > 0 ||
    (lifecycleBlockers?.pendingRoomDeliveryCount ?? 0) > 0,
  );
  const isDeleting = bot.lifecycle === "deleting" || bot.lifecycle === "deleted";
  const gt = useGT();
  const appearance = botAppearanceKey(bot.avatar ?? bot.avatarId);
  const restoreBlocked =
    bot.archived && appearance !== null && occupiedLooks?.has(appearance) === true;
  const canSubmitArchive =
    !bot.archived &&
    !isDeleting &&
    !lifecycleBlockers?.loadingImpact &&
    !missingSuccessor &&
    !hasWorkBlockers;

  const handoverSelection = (): BotLifecycleHandoverSelection | undefined => {
    if (!lifecycleBlockers) return undefined;
    const resolvedRooms: Record<string, string> = {};
    for (const room of lifecycleBlockers.coordinatorRooms) {
      const chosen = roomSuccessors[room.roomId];
      if (chosen) resolvedRooms[room.roomId] = chosen;
    }
    return { successorMainBotId: mainSuccessorId, roomCoordinatorSuccessors: resolvedRooms };
  };

  const progress = lifecycleBlockers?.deletionProgress;
  const percent = progress ? Math.max(0, Math.min(100, progress.percentComplete)) : 0;

  return (
    <>
      {automationsSlot}
      <FormSection title={<T>Lifecycle</T>}>
        <FormRow
          description={
            restoreBlocked
              ? gt("Another Bot uses this look. Change its appearance before restoring this Bot.")
              : null
          }
          label={
            bot.lifecycle === "deleting" ? (
              <T>Deleting</T>
            ) : bot.lifecycle === "deleted" ? (
              <T>Deleted</T>
            ) : bot.archived ? (
              <T>Archived</T>
            ) : (
              <T>Active</T>
            )
          }
          control={
            !isDeleting && (
              <Button
                variant="secondary"
                size="compact"
                disabled={bot.archived ? restoreBlocked : !canSubmitArchive}
                onClick={() => (bot.archived ? onRestoreBot() : onArchiveBot(handoverSelection()))}
              >
                {bot.archived ? <T>Restore</T> : <T>Archive Bot</T>}
              </Button>
            )
          }
        />
        {onSetMainBot &&
        !bot.archived &&
        bot.lifecycle !== "deleting" &&
        bot.lifecycle !== "deleted" &&
        bot.isMain !== true ? (
          <FormRow
            label={<T>Main Bot</T>}
            description={<T>This companion becomes the main Bot for new conversations.</T>}
            control={
              <Button variant="secondary" size="compact" onClick={onSetMainBot}>
                <T>Set as main</T>
              </Button>
            }
          />
        ) : null}
        {lifecycleBlockers && (
          <HandoverSection
            blockers={lifecycleBlockers}
            mainSuccessorId={mainSuccessorId}
            roomSuccessors={roomSuccessors}
            onMainChange={(id) => {
              setLocalMain(id);
              lifecycleBlockers.onSelectMainSuccessor?.(id);
            }}
            onRoomChange={(roomId, id) => {
              setLocalRooms((prev) => ({ ...prev, [roomId]: id }));
              lifecycleBlockers.onSelectRoomSuccessor?.(roomId, id);
            }}
          />
        )}
      </FormSection>
      <FormSection title={<T>Danger zone</T>} description={deletionImpact}>
        {progress && (
          <div data-relation="deletion-progress" data-retryable={progress.isRetryable}>
            <div data-relation="deletion-progress-header">
              <span>{formatDeletionStepLabel(progress.currentStep)}</span>
              <span data-ex-tabular="">{percent}%</span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
              data-relation="deletion-progress-track"
            >
              <div data-relation="deletion-progress-fill" style={{ width: `${percent}%` }} />
            </div>
            {progress.lastError && <p data-relation="relation-note">{progress.lastError}</p>}
            {(progress.isRetryable || progress.canResume) &&
              lifecycleBlockers?.onResumeDeletionCleanup && (
                <div>
                  <Button
                    variant="secondary"
                    size="compact"
                    onClick={lifecycleBlockers.onResumeDeletionCleanup}
                  >
                    <T>Resume cleanup</T>
                  </Button>
                </div>
              )}
          </div>
        )}
        {!isDeleting && (
          <div data-relation="persona-actions">
            {confirm ? (
              <>
                <Button
                  variant="destructive"
                  size="compact"
                  disabled={isPermanentDeleteConfirmDisabled(lifecycleBlockers, missingSuccessor)}
                  onClick={() => {
                    setConfirm(false);
                    onDeleteBot(handoverSelection());
                  }}
                >
                  <T>Confirm permanent deletion</T>
                </Button>
                <Button variant="ghost" size="compact" onClick={() => setConfirm(false)}>
                  <T>Cancel</T>
                </Button>
              </>
            ) : (
              <Button variant="ghost-destructive" size="compact" onClick={() => setConfirm(true)}>
                <T>Delete permanently</T>
              </Button>
            )}
          </div>
        )}
      </FormSection>
    </>
  );
}
