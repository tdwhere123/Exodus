import type {
  BotSkillConfig,
  ManagedSkillPackage,
  ManageSkillPackagePayload,
} from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import { useState } from "react";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import type { SkillNeighbor } from "./BotSkillsSection";

type Action =
  | { readonly operation: "install" }
  | { readonly operation: "upgrade" | "remove" | "disable"; readonly item: ManagedSkillPackage };
type Result = "accepted" | "stale" | "rejected" | "unknown";
type Write = (
  payload: ManageSkillPackagePayload,
  expectedVersion: number | null,
) => Promise<Result>;

type Intent = Action | { readonly operation: "enable"; readonly item: ManagedSkillPackage };

async function writeIntent(
  intent: Intent,
  file: File | null,
  write: Write,
): Promise<Result | "invalid" | "unreadable"> {
  try {
    let payload: ManageSkillPackagePayload;
    if (intent.operation === "install" || intent.operation === "upgrade") {
      if (
        !file ||
        file.name.toLowerCase() !== "skill.md" ||
        file.size > 32_768 ||
        file.size === 0
      ) {
        return "invalid";
      }
      let document: string;
      try {
        document = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        return "unreadable";
      }
      payload =
        intent.operation === "install"
          ? { operation: "install", document }
          : { operation: "upgrade", skillId: intent.item.skillId, document };
    } else {
      payload = { operation: intent.operation, skillId: intent.item.skillId };
    }
    // Projection readback is the only source of rows, grants and versions, never the file or a receipt.
    return await write(payload, intent.operation === "install" ? null : intent.item.version);
  } catch {
    return "unknown";
  }
}

export function ManagedSkillPackages({
  supported,
  installed,
  assignments,
  bots,
  write,
}: {
  readonly supported: boolean;
  readonly installed: readonly ManagedSkillPackage[];
  readonly assignments: readonly BotSkillConfig[];
  readonly bots: readonly SkillNeighbor[];
  readonly write: Write | undefined;
}) {
  const gt = useGT();
  const [action, setAction] = useState<Action | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = (next: Action | null) => {
    setError(null);
    setFile(null);
    setAction(next);
  };
  const apply = async (intent: Intent) => {
    if (!write || busy) return;
    setBusy(true);
    setError(null);
    const result = await writeIntent(intent, file, write);
    setBusy(false);
    switch (result) {
      case "accepted":
        choose(null);
        break;
      case "invalid":
        setError(gt("Choose a UTF-8 SKILL.md file no larger than 32 KB."));
        break;
      case "unreadable":
        setError(gt("Could not read the selected Markdown file."));
        break;
      case "stale":
        setError(gt("This skill changed. Check the current version and try again."));
        break;
      case "rejected":
        setError(
          gt("The host rejected this change. Check permission, the skill header and its version."),
        );
        break;
      case "unknown":
        setError(gt("Unable to confirm the change. Reconnect to check the host before retrying."));
        break;
    }
  };
  const needsFile = action?.operation === "install" || action?.operation === "upgrade";
  return (
    <FormSection
      title={gt("Installed on this host")}
      description={gt(
        "Install trusted Markdown only. Enable it here, then assign it to a neighbor below. Project skills take precedence.",
      )}
      action={
        supported &&
        write && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || action !== null}
            onClick={() => choose({ operation: "install" })}
          >
            {gt("Install SKILL.md")}
          </Button>
        )
      }
    >
      {!supported && <p role="status">{gt("This host cannot load local Markdown skills.")}</p>}
      {!write && <p role="status">{gt("You can view these skills but cannot change them.")}</p>}
      {!installed.length ? (
        <p>{gt("No local skills installed")}</p>
      ) : (
        <InsetGroup>
          {installed.map((item) => {
            const recipients = bots
              .filter((bot) =>
                assignments.some(
                  (config) => config.skillId === item.skillId && config.botId === bot.botId,
                ),
              )
              .map((bot) => bot.name);
            return (
              <FormRow
                key={item.skillId}
                layout="stacked"
                label={`${item.name} · ${item.release} · ${item.enabled ? gt("Enabled") : gt("Disabled")}`}
                description={
                  <>
                    {item.description}
                    <br />
                    {recipients.length
                      ? gt("Assigned to {names}", { names: recipients.join(", ") })
                      : gt("Not assigned")}{" "}
                    · <code>SHA-256 {item.digest.slice(0, 12)}</code>
                  </>
                }
                control={
                  write && (
                    <span data-slot="skill-actions">
                      {item.enabled ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy || action !== null}
                          onClick={() => choose({ operation: "disable", item })}
                        >
                          {gt("Disable")}
                        </Button>
                      ) : (
                        supported && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy || action !== null}
                            onClick={() => void apply({ operation: "enable", item })}
                          >
                            {gt("Enable")}
                          </Button>
                        )
                      )}
                      {supported && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy || action !== null}
                          onClick={() => choose({ operation: "upgrade", item })}
                        >
                          {gt("Update")}
                        </Button>
                      )}
                      <Button
                        variant="ghost-destructive"
                        size="sm"
                        disabled={busy || action !== null}
                        onClick={() => choose({ operation: "remove", item })}
                      >
                        {gt("Remove")}
                      </Button>
                    </span>
                  )
                }
              />
            );
          })}
        </InsetGroup>
      )}
      {action && write && (
        <div
          data-slot="skill-confirm"
          key={action.operation === "install" ? "install" : action.item.skillId}
        >
          {action.operation !== "install" && (
            <p>
              {gt("This clears all neighbor assignments for {name}.", { name: action.item.name })}
            </p>
          )}
          {needsFile && (
            <label>
              {gt(
                "Send one SKILL.md file to this host (32 KB max). Include name and description in the YAML header. Updates need the same name and a new version.",
              )}
              <input
                type="file"
                accept=".md,text/markdown"
                disabled={busy}
                aria-label={gt("Choose SKILL.md")}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </label>
          )}
          <span data-slot="skill-actions">
            <Button
              size="sm"
              disabled={busy || (needsFile && !file)}
              onClick={() => void apply(action)}
            >
              {action.operation === "install"
                ? gt("Install")
                : action.operation === "upgrade"
                  ? gt("Confirm update")
                  : action.operation === "disable"
                    ? gt("Confirm disable")
                    : gt("Confirm removal")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => choose(null)}>
              {gt("Cancel")}
            </Button>
          </span>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </FormSection>
  );
}
