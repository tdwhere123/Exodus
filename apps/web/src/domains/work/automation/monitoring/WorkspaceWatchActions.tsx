import type { AutomationGrantCeiling } from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import {
  AutomationGrantId,
  type BotId,
  type EnvironmentId,
  NonNegativeInt,
  PositiveInt,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import { documentExtensionsCommand } from "~/domains/environment/observation/observationQueries";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { ConnectedAutomationEditorModal } from "../connected/ConnectedAutomationEditorModal";
import {
  buildApproveAutomationProposalPlan,
  buildApproveContinuousGrantPlan,
  buildRevokeContinuousGrantPlan,
  classifyAutomationCommandResult,
  makeAutomationRequestId,
  selectAutomationReportTargets,
  type AutomationCommandPlan,
} from "../connected/automationProjection";
import { useConnectedAutomationRuntime } from "../connected/useAutomationRuntime";
import { resolveContinuousGrantState } from "../connected/automationDisplayHelpers";
import { WORKSPACE_FILES_SOURCE_KIND } from "../sources/subscriptionSourceConfig";
import { ListenerTitleAccess } from "./ListenerTitleAccess";

function listenerCeiling(
  subscription: ObservationSubscription,
  projectId: ProjectId,
  rule: ObservationRule,
  summaryTransform?: AutomationGrantCeiling["summaryTransform"],
): AutomationGrantCeiling {
  const targetId = rule.action.reportTargetConversationId ?? rule.reportTargetConversationId;
  const audience = rule.action.audience;
  return {
    schemaVersion: 1,
    ...(summaryTransform ? { summaryTransform } : {}),
    sourceSelectors: [
      {
        ownerKind: "project",
        projectId,
        sourceKind: WORKSPACE_FILES_SOURCE_KIND,
        subscription: {
          subscriptionId: subscription.subscriptionId,
          ruleId: rule.ruleId,
          targetKey: subscription.targetKey,
          filterDigest: subscription.filterDigest,
        },
      },
    ],
    triggers: [WORKSPACE_FILES_SOURCE_KIND],
    allowedActions: [{ schemaVersion: 1, executorKind: "bot_worker", toolIds: [], audience }],
    allowedToolIds: [],
    allowedAudiences: [audience],
    allowedReportConversationIds: targetId ? [targetId] : [],
    runtimeCeiling: { maxRuntimeMode: "approval-required" },
    minIntervalMs: NonNegativeInt.make(0),
    quotaWindowMs: PositiveInt.make(3_600_000),
    maxRunsPerWindow: PositiveInt.make(10),
    maxCostUnitsPerWindow: null,
    maxConcurrency: PositiveInt.make(1),
    maxDepth: NonNegativeInt.make(0),
    maxFanOut: PositiveInt.make(1),
    allowWebhook: false,
    allowOfflineCatchup: false,
  };
}

type SummaryTransform = NonNullable<AutomationGrantCeiling["summaryTransform"]>;

function ListenerApproval({
  environmentId,
  botId,
  pending,
  approve,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly pending: boolean;
  readonly approve: (transform?: SummaryTransform) => void;
}) {
  const gt = useGT();
  const list = useAtomCommand(documentExtensionsCommand, { reportFailure: false });
  const [options, setOptions] = useState<
    readonly { label: string; transform: SummaryTransform }[] | "loading" | "failed"
  >();
  const [selected, setSelected] = useState<SummaryTransform>();
  async function load() {
    setOptions("loading");
    try {
      const response = await list({ environmentId, input: { action: "list" } });
      if (response._tag !== "Success" || response.value.kind !== "catalog") {
        setOptions("failed");
        return;
      }
      setOptions(
        response.value.extensions.flatMap((entry) => {
          if (!entry.enabled || !entry.botIds.includes(botId)) return [];
          const release = entry.releases.find(
            (item) =>
              item.digest === entry.installedDigest && !item.withdrawn && item.summary === true,
          );
          return release
            ? [
                {
                  label: `${release.title} · ${entry.id} · ${release.version}`,
                  transform: { id: entry.id, digest: release.digest, revision: entry.revision },
                },
              ]
            : [];
        }),
      );
    } catch {
      setOptions("failed");
    }
  }
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      {options && typeof options !== "string" && options.length > 0 ? (
        <label className="grid w-full min-w-0 gap-1">
          <T>File event title</T>
          <select
            className="min-w-0"
            disabled={pending}
            value={selected?.digest ?? ""}
            onChange={(event) =>
              setSelected(
                options.find((item) => item.transform.digest === event.currentTarget.value)
                  ?.transform,
              )
            }
          >
            <option value="">{gt("Keep original title")}</option>
            {options.map(({ label, transform }) => (
              <option key={transform.digest} value={transform.digest}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={pending || options === "loading"}
          onClick={() => void load()}
        >
          {options === "loading" ? <T>Loading extensions…</T> : <T>Load title extensions</T>}
        </Button>
      )}
      {options === "failed" && (
        <p role="alert">
          <T>Could not load extensions.</T>
        </p>
      )}
      {options?.length === 0 && (
        <p>
          <T>No enabled title extensions authorized for this Bot.</T>
        </p>
      )}
      {selected && (
        <p className="text-(--ex-text-muted)">
          <T>
            This version transforms each authorized file event title locally before the Worker
            receives it. No file contents or extra tools. An upgrade or revoked access blocks
            processing without a fallback.
          </T>
        </p>
      )}
      <Button
        size="xs"
        variant="secondary"
        disabled={pending || options === "loading"}
        onClick={() => approve(selected)}
      >
        <T>Allow this listener</T>
      </Button>
    </div>
  );
}

export function WorkspaceWatchActions({
  subscription,
}: {
  readonly subscription: ObservationSubscription;
}) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const { domainState, observationState, dispatchCommand, liveStatus } =
    useConnectedAutomationRuntime({});
  const projectId = subscription.projectId;
  if (
    !environmentId ||
    !projectId ||
    liveStatus === "loading" ||
    liveStatus === "error" ||
    observationState.subscriptions[subscription.subscriptionId]?.version !== subscription.version
  )
    return null;
  const actionsReady = liveStatus === "ready";
  const rules = Object.values(observationState.rules).filter(
    (rule) =>
      rule.subscriptionId === subscription.subscriptionId &&
      rule.status !== "unbound" &&
      rule.status !== "revoked",
  );
  const targets = selectAutomationReportTargets(domainState);
  const access = Object.values(domainState.grants).filter(
    (grant) =>
      grant.projectId === projectId &&
      grant.status === "active" &&
      domainState.bots[grant.botId]?.lifecycle === "active",
  );
  async function send(plan: AutomationCommandPlan) {
    if (!actionsReady || sending.current) return;
    if (plan.kind === "invalid") {
      setError(plan.message);
      return;
    }
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      const receipt = classifyAutomationCommandResult(await dispatchCommand(plan.envelope));
      if (receipt.kind === "error") setError(receipt.message);
    } catch {
      setError(gt("Check the Host before retrying. The result is unknown."));
    }
    sending.current = false;
    setPending(false);
  }

  return (
    <section className="grid gap-2 text-xs" aria-label={gt("Listener automations")}>
      <p className="text-(--ex-text-muted)">
        <T>Changes appear in Activity. A report or ongoing task needs a separate rule.</T>
      </p>
      {!actionsReady && (
        <p role="status" className="text-(--ex-text-muted)">
          <T>Syncing latest permissions and rules…</T>
        </p>
      )}
      {rules.map((rule) => {
        const botId = rule.responsibleBotId;
        const targetId = rule.action.reportTargetConversationId ?? rule.reportTargetConversationId;
        const target = targets.find((item) => item.conversationId === targetId);
        const bound = resolveContinuousGrantState(observationState, rule);
        const grant = Object.values(observationState.automationGrants).find(
          (candidate) =>
            (!rule.grantId || candidate.grantId === rule.grantId) &&
            candidate.botId === botId &&
            candidate.revokedAt === null &&
            candidate.ceiling.sourceSelectors.some(
              (selector) =>
                selector.ownerKind === "project" &&
                selector.subscription?.ruleId === rule.ruleId &&
                selector.subscription.subscriptionId === subscription.subscriptionId,
            ),
        );
        const allowed = access.some((row) => row.botId === botId);
        const audience = rule.action.audience;
        const canGrant =
          botId &&
          allowed &&
          rule.creatorKind === "user" &&
          rule.targetProjectId === projectId &&
          rule.executorKind === "bot_worker" &&
          audience.kind === "project" &&
          audience.projectId === projectId &&
          rule.action.toolIds.length === 0 &&
          !rule.offlineCatchupEnabled &&
          (!targetId || target);
        return (
          <div key={rule.ruleId} className="grid gap-1">
            <strong>{rule.action.subject}</strong>
            <span>
              {botId ? domainState.bots[botId]?.name : rule.workflowName} ·{" "}
              {targetId ? (target?.label ?? gt("Target unavailable")) : gt("Activity only")}
            </span>
            {rule.status === "awaiting_approval" ? (
              <span>
                <T>Awaiting approval</T>
              </span>
            ) : rule.status === "paused" ? (
              <span>
                <T>Rule paused</T>
              </span>
            ) : (
              <span>
                <T>Rule active</T>
              </span>
            )}
            {botId && !allowed ? (
              <span>
                <T>Project access required</T>
              </span>
            ) : rule.status === "active" && botId && bound.status !== "granted" ? (
              <span>
                <T>Execution grant unavailable</T>
              </span>
            ) : null}
            {rule.status === "awaiting_approval" &&
              canGrant &&
              botId &&
              subscription.status === "active" && (
                <div>
                  {!grant ? (
                    <>
                      <p>
                        <T>
                          Allow this Bot to process file changes on this listener, without tools or
                          offline catch-up. Up to 10 runs per hour. Reports are limited to the
                          selected destination.
                        </T>
                      </p>
                      <ListenerApproval
                        key={JSON.stringify([
                          environmentId,
                          subscription.subscriptionId,
                          subscription.version,
                          rule.ruleId,
                          rule.version,
                          botId,
                        ])}
                        environmentId={environmentId}
                        botId={botId}
                        pending={pending || !actionsReady}
                        approve={(transform) =>
                          void send(
                            buildApproveContinuousGrantPlan(domainState, observationState, {
                              botId,
                              projectId,
                              grantId: AutomationGrantId.make(makeAutomationRequestId()),
                              requestId: makeAutomationRequestId(),
                              ceiling: listenerCeiling(subscription, projectId, rule, transform),
                            }),
                          )
                        }
                      />
                    </>
                  ) : grant.ceiling.summaryTransform ? null : bound.matchingActiveGrants.includes(
                      grant,
                    ) ? (
                    <Button
                      size="xs"
                      disabled={pending || !actionsReady}
                      onClick={() =>
                        void send(
                          buildApproveAutomationProposalPlan(
                            observationState,
                            rule,
                            grant.grantId,
                            makeAutomationRequestId(),
                          ),
                        )
                      }
                    >
                      <T>Activate rule</T>
                    </Button>
                  ) : (
                    <T>Listener scope changed. Revoke the previous grant to approve again.</T>
                  )}
                </div>
              )}
            {grant && (
              <div>
                {grant.ceiling.summaryTransform && (
                  <ListenerTitleAccess
                    environmentId={environmentId}
                    rule={rule}
                    grant={grant}
                    disabled={
                      pending ||
                      !actionsReady ||
                      !allowed ||
                      subscription.status !== "active" ||
                      !bound.matchingActiveGrants.includes(grant) ||
                      (rule.status === "awaiting_approval" && !canGrant)
                    }
                    send={send}
                    activate={() =>
                      void send(
                        buildApproveAutomationProposalPlan(
                          observationState,
                          rule,
                          grant.grantId,
                          makeAutomationRequestId(),
                        ),
                      )
                    }
                    authorize={(summaryTransform) =>
                      void send(
                        buildApproveContinuousGrantPlan(domainState, observationState, {
                          requestId: makeAutomationRequestId(),
                          grantId: grant.grantId,
                          botId: grant.botId,
                          projectId: grant.projectId,
                          ceiling: { ...grant.ceiling, summaryTransform },
                        }),
                      )
                    }
                  />
                )}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={pending || !actionsReady}
                  onClick={() =>
                    void send(buildRevokeContinuousGrantPlan(grant, makeAutomationRequestId()))
                  }
                >
                  <T>Revoke automation grant</T>
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
      {subscription.status === "active" &&
        (access.length === 0 ? (
          <T>Grant a Bot access in Projects &amp; Worktrees before adding a rule.</T>
        ) : (
          <div>
            <Button
              size="xs"
              variant="secondary"
              disabled={!actionsReady}
              onClick={() => setOpen(true)}
            >
              <T>Add task or report</T>
            </Button>
          </div>
        ))}
      {open && (
        <ConnectedAutomationEditorModal open onOpenChange={setOpen} listener={subscription} />
      )}
    </section>
  );
}
