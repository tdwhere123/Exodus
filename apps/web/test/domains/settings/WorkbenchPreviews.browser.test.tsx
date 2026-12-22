import { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../render";
import { DailyFiles } from "~/domains/files/daily/DailyFiles";
import { FilesExplorerWorkspace } from "~/domains/files/explorer/FilesExplorerWorkspace";
import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import { useWorkbenchGit } from "~/gallery/specimen/workbench/useWorkbenchGit";
import {
  NOTES_DOC_MARKDOWN,
  NOTES_DOC_PATH,
  PATCH_FILES,
} from "~/gallery/specimen/workbench/workbenchData";
import zh from "~/i18n/translations/zh.json";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { TooltipProvider } from "~/ui/overlays/tooltip";
import "~/index.css";
import "~/shell/workspaceAppearance.css";
import "~/space/space.css";

const draftScope = {};
const draftAccess = { current: () => draftScope, subscribe: () => () => {} };

type Locale = "zh" | "en";
type Mode = "light" | "dark";

function History({ locale, mode }: { locale: Locale; mode: Mode }) {
  const git = useWorkbenchGit(locale, mode);
  return <GitWorkbench {...git} defaultTab="graph" />;
}

function Recent({ locale }: { locale: Locale }) {
  const names = locale === "zh" ? ["小满", "知秋", "青禾"] : ["Xi", "Mira", "Ren"];
  const titles =
    locale === "zh"
      ? ["湖畔随笔", "十二月的书单", "山谷拍摄手记", "给明年的信", "清晨的散步路线", "咖啡豆记录"]
      : [
          "Lake notes",
          "Reading list",
          "Valley photos",
          "Next year",
          "Morning walks",
          "Coffee journal",
        ];
  const bots = ["xi", "mira", "ren"].map((avatar, i) => ({
    botId: BotId.make(avatar),
    avatar,
    name: names[i]!,
  }));
  const documents = titles.map((title, i) => ({
    title: title + ".md",
    ownerBotId: bots[i % bots.length]!.botId,
    documentId: String(i),
    projectId: null,
    updatedAt: "2026-12-10T12:00:00.000Z",
    sharedWith: [],
  }));
  return (
    <DailyFiles
      draftAccess={draftAccess}
      bots={bots}
      visible
      projects={[]}
      environmentId={EnvironmentId.make("preview")}
      canWrite
      execute={async () => ({ kind: "list", documents })}
      onProject={() => {}}
    />
  );
}

const paths = [
  "docs/architecture.md",
  NOTES_DOC_PATH,
  "src/contacts/orders.ts",
  "src/contacts/rail.ts",
  "src/sync/mergeAnnotations.ts",
  "src/sync/vectorClock.ts",
  "README.md",
];

// VITE_EXODUS_SETTINGS_CAPTURE=1 writes the catalog sources for WebP encoding (quality 92).
it.each([
  ["en", "light"],
  ["en", "dark"],
  ["zh", "light"],
  ["zh", "dark"],
] as const)(
  "keeps workbench content and commit metadata readable in %s %s",
  async (locale, mode) => {
    const views = {
      git: <History locale={locale} mode={mode} />,
      file: (
        <FilesExplorerWorkspace
          projectName="Exodus"
          entries={paths.map((path) => ({ path, kind: "file" }))}
          selectedPath={NOTES_DOC_PATH}
          fileStatus="ready"
          previewContent={{ text: NOTES_DOC_MARKDOWN[locale] }}
          onSelectFile={() => {}}
          onReferenceInChat={() => {}}
        />
      ),
      diff: (
        <DiffSurface
          files={PATCH_FILES}
          appearance={mode}
          navigation="rail"
          onOpenFile={() => {}}
          onBringToConversation={() => {}}
        />
      ),
      "daily-files": <Recent locale={locale} />,
    };
    await page.viewport(680, 376);
    for (const [id, view] of Object.entries(views)) {
      await using screen = await render(
        <GTProvider locale={locale} translations={{ en: {}, zh }}>
          <TooltipProvider>
            <div
              {...resolveExodusThemeAttributes(mode === "dark" ? "dark" : "grove")}
              data-ex-desktop=""
            >
              <div
                data-connected="panel"
                data-pane-id="catalog"
                style={{ height: 376, overflow: "hidden" }}
              >
                {view}
              </div>
            </div>
          </TooltipProvider>
        </GTProvider>,
        { router: false },
      );
      const panel = screen.container.querySelector<HTMLElement>("[data-pane-id]")!;
      if (id === "diff") {
        await expect
          .poll(
            () => {
              const line = panel
                .querySelector("diffs-container")
                ?.shadowRoot?.querySelector("[data-line]");
              return line && getComputedStyle(line).fontSize;
            },
            { timeout: 10_000 },
          )
          .toBe("11px");
      }
      if (id === "file") {
        await expect
          .element(screen.getByText(NOTES_DOC_MARKDOWN[locale].split("\n")[0]!.slice(2)))
          .toBeVisible();
      }
      if (id === "daily-files")
        await expect
          .element(screen.getByText(locale === "zh" ? "湖畔随笔.md" : "Lake notes.md"))
          .toBeVisible();
      if (id === "git") {
        await page.viewport(620, 376);
        const rows = panel.querySelectorAll<HTMLElement>('[data-slot="git-graph-row"]');
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) {
          for (const field of ["subject", "author", "date", "sha"]) {
            expect(
              row.querySelector<HTMLElement>(`[data-slot="git-graph-${field}"]`)!.clientWidth,
            ).toBeGreaterThan(0);
          }
          expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
        }
        await page.viewport(680, 376);
      }
      expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
      if (import.meta.env.VITE_EXODUS_SETTINGS_CAPTURE === "1") {
        await document.fonts.ready;
        await Promise.all(Array.from(panel.querySelectorAll("img"), (image) => image.decode()));
        await page.screenshot({
          path: `.workbench-previews/${id}-${locale}-${mode}.png`,
          animations: "disabled",
        });
      }
    }
  },
);
