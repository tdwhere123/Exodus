import { useAtomValue } from "@effect/atom-react";
import { makeUpdateAutomationRuleEnvelope } from "@exodus/client-runtime/automation";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import type { AutomationGrant } from "@exodus/contracts/automation";
import type { ObservationRule } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, Var } from "gt-react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { documentNavigationQuery } from "~/domains/environment/observation/observationQueries";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { Button } from "~/ui/primitives/button";
import {
  makeAutomationRequestId,
  type AutomationCommandPlan,
} from "../connected/automationCommands";

export function ListenerTitleAccess({
  environmentId,
  rule,
  grant,
  disabled,
  authorize,
  send,
  activate,
}: {
  readonly environmentId: EnvironmentId;
  readonly rule: ObservationRule;
  readonly grant: AutomationGrant;
  readonly disabled: boolean;
  readonly authorize: (pin: NonNullable<AutomationGrant["ceiling"]["summaryTransform"]>) => void;
  readonly send: (plan: AutomationCommandPlan) => void;
  readonly activate: () => void;
}) {
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const canInspect = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const query = useEnvironmentQuery(
    generation && canInspect
      ? documentNavigationQuery({ environmentId, input: { environmentId, generation } })
      : null,
  );
  const pin = grant.ceiling.summaryTransform;
  if (!pin) return null;
  const catalog = query.isSuccess && query.data?.kind === "catalog" ? query.data.extensions : null;
  const entry = catalog?.find((item) => item.id === pin.id);
  const installed = entry?.releases.find(
    (item) => item.digest === entry.installedDigest && !item.withdrawn && item.summary,
  );
  const validFrom = entry?.grantValidFrom?.[grant.botId];
  const awaiting = rule.status === "awaiting_approval";
  return (
    <div className="grid justify-items-start gap-1">
      <p className="wrap-anywhere text-(--ex-text-muted)">
        <T>File event title</T> · {pin.id} ·{" "}
        <T>
          Revision <Var>{pin.revision}</Var>
        </T>{" "}
        · {pin.digest.slice(0, 12)}
      </p>
      {!catalog || !generation || !canInspect ? (
        <p>
          <T>Title extension access is unverified.</T>
        </p>
      ) : !installed ? (
        <p>
          <T>Install a version that supports event titles.</T>
        </p>
      ) : !entry?.enabled ? (
        <p>
          <T>Title extension disabled. Enable it in Extensions.</T>
        </p>
      ) : !entry.botIds.includes(grant.botId) || validFrom === undefined ? (
        <p>
          <T>Grant this Bot access in Extensions before rebinding.</T>
        </p>
      ) : installed.digest !== pin.digest ||
        validFrom > pin.revision ||
        pin.revision > entry.revision ? (
        <>
          <p>
            <T>Title extension access expired. Processing is blocked.</T>
          </p>
          <Button
            size="xs"
            disabled={disabled || query.isPending}
            onClick={() =>
              authorize({ id: entry.id, digest: installed.digest, revision: entry.revision })
            }
          >
            <T>
              Authorize title extension <Var>{installed.version}</Var> for this rule
            </T>
          </Button>
        </>
      ) : awaiting ? (
        <Button size="xs" disabled={disabled || query.isPending} onClick={activate}>
          <T>Activate rule</T>
        </Button>
      ) : rule.grantId !== grant.grantId || rule.grantRevision !== grant.revision ? (
        <Button
          size="xs"
          disabled={disabled || query.isPending || !!rule.pendingProposal}
          onClick={() =>
            send({
              kind: "ready",
              envelope: makeUpdateAutomationRuleEnvelope({
                requestId: makeAutomationRequestId(),
                expectedVersion: rule.version,
                ruleId: rule.ruleId,
                subscriptionId: rule.subscriptionId,
                grantId: grant.grantId,
                expectedGrantRevision: grant.revision,
              }),
            })
          }
        >
          <T>
            Rebind rule to title extension <Var>{installed.version}</Var>
          </T>
        </Button>
      ) : (
        <p>
          <T>Title extension ready</T> · {installed.version}
        </p>
      )}
      {generation && canInspect ? (
        <Button variant="ghost-muted" size="xs" disabled={query.isPending} onClick={query.refresh}>
          <T>Check title access</T>
        </Button>
      ) : null}
    </div>
  );
}
