import type { ManagedSkillPackage } from "@exodus/contracts/bot";
import { reviewedPiPackage } from "@exodus/shared/exodusSkills";
import { T, useGT } from "gt-react";
import { useRef, useState, type ComponentProps } from "react";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import type { ManagedSkillPackages } from "./ManagedSkillPackages";

async function readPackage(selection: readonly File[]) {
  const root = selection[0]?.webkitRelativePath.split("/")[0];
  if (!root) throw new Error("Missing package folder");
  const files = [];
  for (const file of selection) {
    if (!file.webkitRelativePath.startsWith(root + "/")) throw new Error("Mixed package roots");
    const path = file.webkitRelativePath.slice(root.length + 1);
    // Ignore development dependencies and unrelated files without reading their contents.
    if (!/^(?:package\.json$|LICENSE$|(?:agents|extensions|hooks|skills)\/)/.test(path)) continue;
    if (files.length >= 96 || file.size > 32768 * 4) throw new Error("Invalid package size");
    const contents = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      await file.arrayBuffer(),
    );
    files.push({ path, contents });
  }
  return { files, ...reviewedPiPackage(files) };
}

export function ReviewedPiPackage({
  existing,
  write,
  onCoreOnly,
}: {
  onCoreOnly: () => void;
  existing: ManagedSkillPackage | undefined;
  write: NonNullable<ComponentProps<typeof ManagedSkillPackages>["write"]>;
}) {
  const gt = useGT();
  const picker = useRef<HTMLInputElement>(null);
  const [review, setReview] = useState<Awaited<ReturnType<typeof readPackage>>>();
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<
    "idle" | "reading" | "invalid" | "writing" | "waiting" | "unknown" | "rejected" | "stale"
  >("idle");
  const busy =
    phase === "reading" ||
    phase === "writing" ||
    phase === "waiting" ||
    phase === "unknown" ||
    phase === "stale";
  async function inspect(files: readonly File[]) {
    if (!files.length || busy) return;
    setConsent(false);
    setReview(undefined);
    setPhase("reading");
    try {
      setReview(await readPackage(files));
      setPhase("idle");
    } catch {
      setPhase("invalid");
    }
  }
  async function install() {
    if (!review || !consent || busy) return;
    setPhase("writing");
    const { document, files, digest } = review;
    const piPackage = { files, digest, acceptNativeHooks: true } as const;
    try {
      const receipt = await write(
        existing
          ? { operation: "upgrade", skillId: existing.skillId, document, piPackage }
          : { operation: "install", document, piPackage },
        existing?.version ?? null,
      );
      setPhase(typeof receipt === "string" ? receipt : "waiting");
    } catch {
      setPhase("unknown");
    }
  }
  return (
    <section className="grid justify-items-start gap-3 py-4">
      <strong>{gt("@tdwhere/do-it-pi · 0.20.0")}</strong>
      <p>
        <T>
          Choose the unpacked do-it-pi folder. Only the reviewed Linux x64 package is supported.
        </T>
      </p>
      <input
        hidden
        type="file"
        multiple
        ref={(el) => {
          picker.current = el;
          el?.setAttribute("webkitdirectory", "");
        }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void inspect(files);
        }}
      />
      <div data-extension-detail-actions="">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          {phase === "reading" ? gt("Loading…") : gt("Review plugin folder")}
        </Button>
        {!existing && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={onCoreOnly}>
            {gt("Use only the core Skill")}
          </Button>
        )}
      </div>
      {phase === "invalid" && (
        <p role="alert">
          <T>This folder does not match the reviewed package. Nothing was sent.</T>
        </p>
      )}
      {review && (
        <>
          <div className="grid min-w-0 gap-1 wrap-anywhere">
            <strong>
              <T>Native hooks</T> · {review.release}
            </strong>
            <p>{review.components.hooks.join(", ")}</p>
            <p className="text-(--ex-text-muted)">
              {existing ? (
                <T>Replacing this Skill clears its assignments and leaves the plugin disabled.</T>
              ) : (
                <T>The plugin starts disabled. Enable it and assign it to Bots separately.</T>
              )}
            </p>
          </div>
          <details>
            <summary>
              {gt("{skills} Skills · {prompts} prompts · {hooks} hooks", {
                skills: review.components.skills.length,
                prompts: review.components.prompts.length,
                hooks: review.components.hooks.length,
              })}
            </summary>
            <p>{review.components.skills.join(", ")}</p>
            <p className="break-all">
              {gt("SHA-256")} · {review.digest}
            </p>
            <pre data-skill-source="">{review.document}</pre>
          </details>
          <p>
            <T>Git diff checks, evidence collection and Pi subagents are disabled.</T>
          </p>
          <label className="flex items-start gap-2">
            <Checkbox checked={consent} disabled={busy} onCheckedChange={setConsent} />
            <T>I accept native hooks with Node.js and shell access for this version.</T>
          </label>
          <Button size="sm" disabled={!consent || busy} onClick={() => void install()}>
            {existing ? gt("Replace core Skill with plugin") : gt("Install plugin")}
          </Button>
          {phase === "waiting" && (
            <p role="status">{gt("Waiting for the host to update the skill list…")}</p>
          )}
          {phase === "unknown" && (
            <p role="alert">
              {gt("Unable to confirm the change. Reconnect to check the host before retrying.")}
            </p>
          )}
          {(phase === "rejected" || phase === "stale") && (
            <p role="alert">
              <T>Installation rejected. Check the installed version and host permissions.</T>
            </p>
          )}
        </>
      )}
    </section>
  );
}
