import { prepareSkillDirectory } from "@exodus/client-runtime/bot";
import type {
  BotSkillConfig,
  ManagedSkillPackage,
  ManageSkillPackagePayload,
} from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import type { SkillNeighbor } from "./BotSkillsSection";

type Action =
  | { readonly operation: "install" }
  | { readonly operation: "upgrade" | "remove" | "disable"; readonly item: ManagedSkillPackage };
// A receipt identifies which projection to wait for. It is never a displayed package.
type Receipt = { readonly skillId: string; readonly version: number | null };
type Result = Receipt | "stale" | "rejected" | "unknown";
type Write = (
  payload: ManageSkillPackagePayload,
  expectedVersion: number | null,
) => Promise<Result>;

type Intent = Action | { readonly operation: "enable"; readonly item: ManagedSkillPackage };

async function writeIntent(
  intent: Intent,
  files: readonly File[],
  write: Write,
): Promise<Result | "invalid" | "unreadable"> {
  try {
    let payload: ManageSkillPackagePayload;
    if (intent.operation === "install" || intent.operation === "upgrade") {
      if (
        !files.length ||
        files.length > 33 ||
        files.some((file) => file.size > 32768) ||
        files.reduce((sum, file) => sum + file.size, 0) > 131072
      )
        return "invalid";
      const root = files[0]?.webkitRelativePath?.split("/")[0];
      if (!root && (files.length !== 1 || files[0]?.name.toLowerCase() !== "skill.md"))
        return "invalid";
      const selected = [];
      for (const file of files) {
        if (root && !file.webkitRelativePath.startsWith(root + "/")) return "invalid";
        const path = root ? file.webkitRelativePath.slice(root.length + 1) : "SKILL.md";
        try {
          selected.push({
            path,
            contents: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
          });
        } catch {
          return "unreadable";
        }
      }
      try {
        const prepared = prepareSkillDirectory(selected);
        payload =
          intent.operation === "install"
            ? { operation: "install", ...prepared }
            : { operation: "upgrade", skillId: intent.item.skillId, ...prepared };
      } catch {
        return "invalid";
      }
    } else {
      payload = { operation: intent.operation, skillId: intent.item.skillId };
    }
    // Projection readback is the only source of rows, grants and versions, never the file or a receipt.
    return await write(payload, intent.operation === "install" ? null : intent.item.version);
  } catch {
    return "unknown";
  }
}

type SkillPackagesProps = {
  readonly supported: boolean;
  readonly includeNeighborGuide?: boolean;
  readonly installed: readonly ManagedSkillPackage[];
  readonly assignments: readonly BotSkillConfig[];
  readonly bots: readonly SkillNeighbor[];
  readonly write: Write | undefined;
};

function usePackageChanges({ installed, supported, write }: SkillPackagesProps) {
  const gt = useGT();
  const section = useRef<HTMLElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [files, setFiles] = useState<readonly File[]>([]);
  const [writing, setWriting] = useState(false);
  const [pending, setPending] = useState<Receipt | null>(null);
  if (pending) {
    const current = installed.find((item) => item.skillId === pending.skillId);
    if (pending.version === null ? !current : current && current.version >= pending.version) {
      setPending(null);
    }
  }
  const busy = writing || pending !== null;
  const stale =
    action &&
    (action.operation === "install"
      ? !supported
      : !installed.some(
          (item) =>
            item.skillId === action.item.skillId &&
            item.version === action.item.version &&
            (action.operation !== "upgrade" || item.supported),
        ));
  const [error, setError] = useState<string | null>(null);
  const choose = (next: Action | null) => {
    if (next === null && section.current) {
      const doc = section.current.ownerDocument;
      // A native disabled or removed confirmation button can drop focus to body before readback.
      // Keep the user in this manager unless they already moved focus to another control.
      if (doc.activeElement === doc.body || confirmation.current?.contains(doc.activeElement)) {
        section.current.focus({ preventScroll: true });
      }
    }
    setError(null);
    setFiles([]);
    setAction(next);
  };
  const apply = async (intent: Intent) => {
    if (!write || busy || stale) return;
    setWriting(true);
    setError(null);
    const result = await writeIntent(intent, files, write);
    setWriting(false);
    if (typeof result !== "string") {
      setPending(result);
      choose(null);
      return;
    }
    switch (result) {
      case "invalid":
        setError(
          files[0]?.webkitRelativePath
            ? gt(
                "Choose a root SKILL.md and up to 32 UTF-8 files under scripts or references. Limit each file to 32 KB and the folder to 128 KB.",
              )
            : gt("Choose a UTF-8 SKILL.md file no larger than 32 KB."),
        );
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
  return {
    section,
    confirmation,
    action,
    files,
    setFiles,
    busy,
    pending,
    stale,
    error,
    choose,
    apply,
  };
}

function InstalledPackages({
  installed,
  assignments,
  bots,
  write,
  disabled,
  choose,
  apply,
}: SkillPackagesProps & {
  disabled: boolean;
  choose: (action: Action) => void;
  apply: (intent: Intent) => Promise<void>;
}) {
  const gt = useGT();
  return (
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
            label={
              <span data-slot="skill-package-name">
                <strong>{item.name}</strong>
                <span>{item.release}</span>
                <span>{item.enabled ? gt("Enabled") : gt("Disabled")}</span>
              </span>
            }
            description={
              <>
                {item.description}
                <span data-slot="skill-package-assignment">
                  {recipients.length
                    ? gt("Assigned to {names}", { names: recipients.join(", ") })
                    : gt("Not assigned")}
                </span>
                <details data-slot="skill-package-origin">
                  <summary>
                    {item.fileCount
                      ? gt("Skill folder · {count} files", { count: item.fileCount })
                      : gt("Local Markdown · file digest")}
                  </summary>
                  <code>SHA-256 {item.digest}</code>
                </details>
              </>
            }
            control={
              write && (
                <span data-slot="skill-actions">
                  {item.enabled ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={disabled}
                      onClick={() => choose({ operation: "disable", item })}
                    >
                      {gt("Disable")}
                    </Button>
                  ) : (
                    item.supported && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={disabled}
                        onClick={() => void apply({ operation: "enable", item })}
                      >
                        {gt("Enable")}
                      </Button>
                    )
                  )}
                  {item.supported && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      onClick={() => choose({ operation: "upgrade", item })}
                    >
                      {gt("Update")}
                    </Button>
                  )}
                  <Button
                    variant="ghost-destructive"
                    size="sm"
                    disabled={disabled}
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
  );
}

function SkillFiles({
  busy,
  files,
  setFiles,
}: {
  busy: boolean;
  files: readonly File[];
  setFiles: (files: File[]) => void;
}) {
  const gt = useGT();
  const markdown = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  return (
    <>
      <p>
        {gt("Choose SKILL.md or its folder. Review all files before sending them to this Host.")}
      </p>
      <span data-slot="skill-actions">
        <Button
          size="xs"
          variant="secondary"
          disabled={busy}
          onClick={() => markdown.current?.click()}
        >
          {gt("Choose SKILL.md")}
        </Button>
        <input
          type="file"
          className="sr-only"
          tabIndex={-1}
          ref={markdown}
          accept=".md,text/markdown"
          disabled={busy}
          aria-label={gt("Choose SKILL.md")}
          onChange={(event) => {
            setFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }}
        />
        <Button
          size="xs"
          variant="secondary"
          disabled={busy}
          onClick={() => folder.current?.click()}
        >
          {gt("Choose Skill folder")}
        </Button>
        <input
          type="file"
          className="sr-only"
          tabIndex={-1}
          ref={(element) => {
            folder.current = element;
            element?.setAttribute("webkitdirectory", "");
          }}
          multiple
          disabled={busy}
          aria-label={gt("Choose Skill folder")}
          onChange={(event) => {
            setFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }}
        />
      </span>
      {files.length > 0 && (
        <ul className="max-h-40 overflow-y-auto wrap-anywhere">
          {files.map((file) => (
            <li key={file.webkitRelativePath || file.name}>
              <bdi>{file.webkitRelativePath || file.name}</bdi> · {file.size} B
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function ManagedSkillPackages(props: SkillPackagesProps) {
  const { supported, includeNeighborGuide = true, installed, write } = props;
  const gt = useGT();
  const {
    section,
    confirmation,
    action,
    files,
    setFiles,
    busy,
    pending,
    stale,
    error,
    choose,
    apply,
  } = usePackageChanges(props);
  const needsFile = action?.operation === "install" || action?.operation === "upgrade";
  return (
    <FormSection
      ref={section}
      tabIndex={-1}
      title={gt("Installed on this host")}
      description={
        includeNeighborGuide
          ? gt(
              "Review the files, enable the Skill and choose a Bot below. Project skills take precedence.",
            )
          : gt(
              "Enable the Skill here, then select its name under Installed & connected to choose Bots.",
            )
      }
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
      {pending && <p role="status">{gt("Waiting for the host to update the skill list…")}</p>}
      {!supported && <p role="status">{gt("This host cannot load local Markdown skills.")}</p>}
      {!write && <p role="status">{gt("You can view these skills but cannot change them.")}</p>}
      {!installed.length ? (
        <p>{gt("No local skills installed")}</p>
      ) : (
        <InstalledPackages
          {...props}
          disabled={busy || action !== null}
          choose={choose}
          apply={apply}
        />
      )}
      {action && write && (
        <div
          ref={confirmation}
          data-slot="skill-confirm"
          key={action.operation === "install" ? "install" : action.item.skillId}
        >
          {action.operation !== "install" && (
            <p>
              {gt("This clears all neighbor assignments for {name}.", { name: action.item.name })}
            </p>
          )}
          {needsFile && <SkillFiles busy={busy} files={files} setFiles={setFiles} />}
          <span data-slot="skill-actions">
            <Button
              size="sm"
              disabled={busy || !!stale || (needsFile && !files.length)}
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
      {stale && !busy ? (
        <p role="alert">{gt("This skill changed. Check the current version and try again.")}</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : null}
    </FormSection>
  );
}
