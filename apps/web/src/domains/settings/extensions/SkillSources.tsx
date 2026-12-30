import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import type { ManagedSkillPackage } from "@exodus/contracts/bot";
import { T, useGT, useMessages, msg } from "gt-react";
import { useState, type ComponentProps } from "react";
import {
  ArrowSquareOut,
  CaretRight,
  ListChecks,
  Palette,
  TerminalWindow,
  PuzzlePiece,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import type { ManagedSkillPackages } from "../sections/skills/ManagedSkillPackages";
import { ReviewedPiPackage } from "../sections/skills/ReviewedPiPackage";

export const skillSources = [
  {
    name: "do-it",
    id: "do-it-core",
    digest: "7f9dabbecc79bc24b8d6c168428c284b535f14bdaaa4838cc10b0f7a38092815",
    author: "tdwhere123",
    kind: "plugin",
    icon: PuzzlePiece,
    mark: "git",
    summary: msg(
      "Review code, follow project conventions and check edits with do-it Skills and native Pi hooks.",
    ),
    repo: "tdwhere123/do-it",
    revision: "b17fb225ef5bc84c8fc050ce74229d7d36dc875b",
    path: "skills/do-it/do-it-core",
  },
  {
    name: "Define Goal",
    id: "define-goal",
    digest: "708df89ff19cbae82a762efae036735d1914b5c7e44df1832e0b723f6cd9ee30",
    author: "OpenAI",
    kind: "skill",
    icon: ListChecks,
    mark: "file",
    summary: msg("Turn an open question into a goal with measurable success criteria."),
    repo: "openai/skills",
    revision: "49f948faa9258a0c61caceaf225e179651397431",
    path: "skills/.curated/define-goal",
  },
  {
    name: "Frontend Design",
    id: "frontend-design",
    digest: "d91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3",
    author: "Anthropic · Claude",
    kind: "skill",
    icon: Palette,
    mark: "workflow",
    summary: msg("Choose typography, color and layout for a distinctive interface."),
    repo: "anthropics/skills",
    revision: "c82f95bc9d46711013adb11f692bcd915f559ce0",
    path: "skills/frontend-design",
  },
  {
    name: "Gemini API CLI",
    id: "gemini-api-cli",
    digest: "05e2762eca8a4a2f7a6a0217e84efc50ef8495621ce4116467eb0e4c7e70f10e",
    author: "Google · Gemini",
    kind: "skill",
    icon: TerminalWindow,
    mark: "terminal",
    summary: msg("Work with the Gemini API from a terminal. Requires a separate CLI and account."),
    repo: "google-gemini/gemini-skills",
    revision: "a3dbddf2adb4107367f0a00a62a909b06ea867f1",
    path: "skills/gemini-api-cli",
  },
] as const;
export type SkillSource = (typeof skillSources)[number];
export function publisherForSkill(skill: ManagedSkillPackage) {
  return skillSources.find(
    (source) =>
      source.id === skill.name &&
      (source.digest === skill.digest ||
        (source.kind === "plugin" &&
          skill.source === "pi_package" &&
          skill.components?.name === "@tdwhere/do-it-pi")),
  );
}

export function SkillListing({
  items,
  open,
}: {
  items: readonly SkillSource[];
  open: (item: SkillSource) => void;
}) {
  if (!items.length) return null;
  return (
    <section data-market-group="">
      <h2>
        <T>Skills from publishers</T>
      </h2>
      <div data-market-grid="">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            data-market-item=""
            data-extension-origin={"guide:" + item.id}
            onClick={() => open(item)}
          >
            <span data-view-mark={item.mark}>
              <item.icon size="1.05em" weight="duotone" />
            </span>
            <span data-extension-item-copy="">
              <strong>{item.name}</strong>
              <span>
                {item.author} · {item.kind === "plugin" ? "do-it-pi" : item.id}
              </span>
            </span>
            <CaretRight size={14} />
          </button>
        ))}
      </div>
    </section>
  );
}

export function SkillSourceDetail({
  source,
  piPackagesSupported,
  skills,
  write,
  manage,
}: {
  source: SkillSource;
  piPackagesSupported: boolean;
  skills: readonly ManagedSkillPackage[];
  write: ComponentProps<typeof ManagedSkillPackages>["write"];
  manage: () => void;
}) {
  const t = useMessages();
  const gt = useGT();
  const [doc, setDoc] = useState("");
  const [phase, setPhase] = useState<
    "idle" | "reading" | "failed" | "installing" | "waiting" | "unknown"
  >("idle");
  const existing = skills.find((skill) => skill.name === source.id);
  const [coreOnly, setCoreOnly] = useState(false);
  const canReviewPlugin =
    source.kind === "plugin" && piPackagesSupported && (!existing || existing.supported);
  const plugin =
    (source.kind === "plugin" && existing?.source === "pi_package") ||
    (canReviewPlugin && (!coreOnly || !!existing));
  async function read() {
    setPhase("reading");
    try {
      const response = await fetch(
        "https://raw.githubusercontent.com/" +
          source.repo +
          "/" +
          source.revision +
          "/" +
          source.path +
          "/SKILL.md",
        {
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok) {
        setPhase("failed");
        return;
      }
      const bytes = await response.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (managedSkillDigest(text) !== source.digest) {
        setPhase("failed");
        return;
      }
      setDoc(text);
      setPhase("idle");
    } catch {
      setPhase("failed");
    }
  }
  async function install() {
    if (!write || existing || !doc || phase !== "idle") return;
    setPhase("installing");
    try {
      const result = await write({ operation: "install", document: doc }, null);
      setPhase(typeof result === "string" ? "unknown" : "waiting");
    } catch {
      setPhase("unknown");
    }
  }
  return (
    <article data-official-view="">
      <header>
        <span data-view-mark={source.mark}>
          <source.icon size="1.05em" weight="duotone" />
        </span>
        <div>
          <h2 data-extension-detail-heading="" tabIndex={-1}>
            {source.name}
          </h2>
          <p>
            {source.author} · {plugin ? "do-it-pi" : source.id}
          </p>
        </div>
        <a
          data-connector-docs=""
          href={
            "https://github.com/" +
            source.repo +
            "/tree/" +
            (plugin ? "HEAD/plugins/do-it-pi" : source.revision + "/" + source.path)
          }
          target="_blank"
          rel="noreferrer noopener"
        >
          <T>Source files</T>
          <ArrowSquareOut size={14} />
        </a>
      </header>
      <div data-view-picture="">
        <div data-audience-paper="">
          <strong>{source.name}</strong>
          <p>{t(source.summary)}</p>
        </div>
      </div>
      {plugin ? (
        existing?.source === "pi_package" ? (
          <p>
            {existing.components?.name} · {existing.release}
          </p>
        ) : write ? (
          <ReviewedPiPackage
            key={JSON.stringify([existing?.skillId, existing?.version])}
            existing={existing}
            write={write}
            onCoreOnly={() => setCoreOnly(true)}
          />
        ) : (
          <p>
            <T>Connect a writable Host to install this Skill.</T>
          </p>
        )
      ) : (
        <div data-view-info="">
          <strong>
            {source.repo} · {source.revision.slice(0, 9)}
          </strong>
          <p>
            <T>
              Review the original SKILL.md before installing. Only this file is imported. Enable it
              and assign Bots separately.
            </T>
          </p>
          {doc && <pre data-skill-source="">{doc}</pre>}
          {existing ? (
            <p>
              <T>A Skill with this name is already installed.</T> · {existing.release}
            </p>
          ) : !write ? (
            <p>
              <T>Connect a writable Host to install this Skill.</T>
            </p>
          ) : doc ? (
            <Button size="sm" disabled={phase !== "idle"} onClick={() => void install()}>
              {gt("Install SKILL.md")}
            </Button>
          ) : (
            <Button size="sm" disabled={phase === "reading"} onClick={() => void read()}>
              {phase === "reading" ? gt("Loading…") : gt("Review on this device")}
            </Button>
          )}
          {phase === "failed" && (
            <p role="alert">
              <T>Could not read the pinned file. Check the source or import a local copy.</T>
            </p>
          )}
          {!existing && phase === "waiting" && (
            <p role="status">{gt("Waiting for the host to update the skill list…")}</p>
          )}
          {!existing && phase === "unknown" && (
            <p role="alert">
              {gt("Unable to confirm the change. Reconnect to check the host before retrying.")}
            </p>
          )}
        </div>
      )}
      <div data-extension-detail-actions="">
        {canReviewPlugin && !plugin && write && phase === "idle" && (
          <Button variant="secondary" size="sm" onClick={() => setCoreOnly(false)}>
            {gt("Review plugin folder")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={manage}>
          {gt("Open Skills manager")}
        </Button>
      </div>
    </article>
  );
}
