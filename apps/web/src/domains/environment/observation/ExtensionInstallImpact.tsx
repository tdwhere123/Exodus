import type { DocumentExtensionState } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, Var } from "gt-react";
import { useExodusObservationProjection } from "~/environments/exodus";

function AffectedListeners({
  environmentId,
  entry,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: DocumentExtensionState;
}) {
  const { status, state } = useExodusObservationProjection(environmentId, undefined, [
    "rules",
    "automationGrants",
  ]);
  if (status !== "ready")
    return (
      <p>
        <T>Could not verify which listeners depend on this version.</T>
      </p>
    );
  const affected = Object.values(state.rules).filter((rule) => {
    if (!rule.grantId || rule.status === "revoked" || rule.status === "unbound") return false;
    const grant = state.automationGrants[rule.grantId];
    const pin = grant?.ceiling.summaryTransform;
    return (
      grant?.revokedAt === null && pin?.id === entry.id && pin.digest === entry.installedDigest
    );
  });
  if (!affected.length) return null;
  return (
    <>
      <p>
        <T>
          These rules cannot process events until you enable the extension, grant Bot access and
          rebind the title extension.
        </T>
      </p>
      <ul>
        {affected.map((rule) => (
          <li key={rule.ruleId}>
            <bdi>{rule.action.subject}</bdi>
          </li>
        ))}
      </ul>
    </>
  );
}

export function ExtensionInstallImpact({
  environmentId,
  entry,
  runtime,
  preview,
  summary,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: DocumentExtensionState | undefined;
  readonly runtime: boolean;
  readonly preview: boolean;
  readonly summary: boolean;
}) {
  const installed = entry?.releases.find((release) => release.digest === entry.installedDigest);
  return (
    <>
      {installed && entry && (
        <>
          <p>
            <T>
              Replacing version <Var>{installed.version}</Var> disables the extension and clears
              access for <Var>{entry.botIds.length}</Var> Bots.
            </T>
          </p>
          {installed.summary && <AffectedListeners environmentId={environmentId} entry={entry} />}
        </>
      )}
      {runtime && !installed?.runtime && (
        <p>
          <T>This package runs JavaScript in an isolated environment on your input.</T>
        </p>
      )}
      {preview && !installed?.preview && (
        <p>
          <T>This version adds access to text you enter for a preview.</T>
        </p>
      )}
      {summary && !installed?.summary && (
        <p>
          <T>This version adds event title transformations for authorized monitors.</T>
        </p>
      )}
    </>
  );
}
