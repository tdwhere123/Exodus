import * as skills from "@exodus/shared/exodusSkills";
import { EntityVersion } from "@exodus/contracts/protocol/identity";
import { SkillId } from "@exodus/contracts/execution";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { SkillSourceDetail, skillSources } from "~/domains/settings/extensions/SkillSources";

vi.mock("@exodus/shared/exodusSkills", { spy: true });
initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const documentText = "---\nname: do-it-core\ndescription: Start work\n---\nReview";
const files = [{ path: "skills/do-it-core/SKILL.md", contents: documentText }];
function selectFolder(container: HTMLElement) {
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const selection = [...files, { path: "node_modules/ignored", contents: "other" }].map(
    ({ path, contents }) =>
      Object.defineProperty(new File([contents], path), "webkitRelativePath", {
        value: "plugin/" + path,
      }),
  );
  Object.defineProperty(picker, "files", { value: selection, configurable: true });
  picker.dispatchEvent(new Event("change", { bubbles: true }));
}

const core = {
  name: "do-it-core",
  description: "Start work",
  skillId: SkillId.make("managed:core"),
  release: "1.0",
  digest: "d".repeat(64),
  source: "local_markdown",
  enabled: true,
  supported: true,
  version: EntityVersion.make(12),
  updatedAt: "2026-12-13T00:00:00.000Z",
} as const;

function view(write: () => Promise<"unknown">, upgrade = false) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <SkillSourceDetail
        source={skillSources[0]}
        piPackagesSupported
        skills={upgrade ? [core] : []}
        write={write}
        manage={vi.fn()}
      />
    </GTProvider>
  );
}

it("rejects an incomplete native package locally without offering hook consent", async () => {
  const write = vi.fn(async () => "unknown" as const);
  await using screen = await render(view(write));
  selectFolder(screen.container);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This folder does not match the reviewed package. Nothing was sent.");
  expect(screen.container.querySelector('[role="checkbox"]')).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it.each([false, true])(
  "requires explicit consent and sends a single versioned command, upgrade=%s",
  async (upgrade) => {
    const write = vi.fn(async () => "unknown" as const);
    const digest = "a".repeat(64);
    vi.mocked(skills.reviewedPiPackage).mockReturnValueOnce({
      digest,
      release: "0.20.0",
      document: documentText,
      components: {
        name: "@tdwhere/do-it-pi",
        skills: ["do-it-core"],
        prompts: [],
        hooks: ["session_start"],
        extensions: [],
        references: [],
        disabledFeatures: [],
      },
    });
    await using screen = await render(view(write, upgrade));
    selectFolder(screen.container);
    const install = screen.getByRole("button", {
      name: upgrade ? "Replace core Skill with plugin" : "Install plugin",
    });
    await expect.element(install).toBeDisabled();
    expect(write).not.toHaveBeenCalled();
    await expect.element(screen.getByText("session_start")).toBeVisible();
    await expect
      .element(screen.getByText(upgrade ? /clears its assignments/ : /plugin starts disabled/))
      .toBeVisible();
    await expect.element(screen.getByText(/Node.js and shell access/)).toBeVisible();
    await screen.getByRole("checkbox").click();
    await install.click();
    expect(write).toHaveBeenCalledExactlyOnceWith(
      {
        ...(upgrade ? { operation: "upgrade", skillId: core.skillId } : { operation: "install" }),
        document: documentText,
        piPackage: { files, digest, acceptNativeHooks: true },
      },
      upgrade ? core.version : null,
    );
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Unable to confirm the change. Reconnect to check the host before retrying.",
      );
    await expect.element(install).toBeDisabled();
  },
);
