import { parseBotLook } from "@exodus/contracts/bot";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { neighborTone } from "~/assets/avatars/neighborTone";
import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { BotConfigModal } from "~/domains/relations/bot-config/BotConfigModal";
import { CreateBotModal, PortraitPicker } from "~/domains/relations/bot-config/CreateBotModal";
import type { CreateBotModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import { lookFromDraft } from "~/domains/relations/avatar/botLookDraft";
import { PortraitStage } from "~/ui/motion/PortraitStage";

import { render } from "../../../render";
import { makeWorkspaceDomainState } from "../../conversation/conversationWorkspace.test-fixtures";
import zh from "~/i18n/translations/zh.json";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "zh" ? zh : {}),
});

it("keeps ten portraits centered, selects with the keyboard, and preserves the labeled fallback", async () => {
  const onPick = vi.fn();
  const avatar = NEIGHBOR_AVATARS[0]!;
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <main style={{ inlineSize: 620 }}>
        <PortraitPicker selected={avatar.id} onPick={onPick} />
        <PortraitStage
          size={48}
          src="/deliberately-missing-portrait"
          alt="Custom avatar"
          fallbackLabel="Lin"
        />
        <PortraitStage
          size={48}
          src={avatar.headshot.src}
          alt="Configuration preview"
          opticalCenter={avatar.headshot.opticalCenter}
        />
        <PortraitStage
          size={48}
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'/%3E"
          alt="Uploaded preview"
        />
      </main>
    </GTProvider>,
    { router: false },
  );
  const candidates = screen.getByRole("button", { name: / portrait$/ });
  expect(candidates.elements()).toHaveLength(10);
  const selected = screen.getByRole("button", { name: `${avatar.displayName} portrait` });
  await expect.element(selected).toHaveAttribute("aria-pressed", "true");
  const button = selected.element() as HTMLButtonElement;
  const picture = button.querySelector<HTMLElement>('[data-slot="portrait-stage"]')!;
  const br = button.getBoundingClientRect();
  const pr = picture.getBoundingClientRect();
  expect(Math.abs((br.left + br.right) / 2 - (pr.left + pr.right) / 2)).toBeLessThan(1);
  expect(Math.abs((br.top + br.bottom) / 2 - (pr.top + pr.bottom) / 2)).toBeLessThan(1);
  const preview = screen.getByRole("img", { name: "Configuration preview" }).element();
  const frame = preview.closest('[data-slot="portrait-stage"]')!;
  // The square built-in poster already includes the same margin as the motion canvas.
  const bounds = frame.getBoundingClientRect();
  const image = preview.getBoundingClientRect();
  expect([bounds.width, bounds.height]).toEqual([48, 48]);
  expect([image.left, image.top, image.width, image.height]).toEqual([
    bounds.left,
    bounds.top,
    48,
    48,
  ]);
  const uploaded = screen.getByRole("img", { name: "Uploaded preview" }).element();
  const uploadFrame = uploaded.closest('[data-slot="portrait-stage"]')!;
  expect(parseFloat(getComputedStyle(uploadFrame).paddingLeft)).toBeCloseTo(3.84);
  await expect.element(screen.getByRole("img", { name: "Custom avatar" })).toHaveTextContent("L");
  const second = screen
    .getByRole("button", { name: `${NEIGHBOR_AVATARS[1]!.displayName} portrait` })
    .element() as HTMLButtonElement;
  second.focus();
  await userEvent.keyboard("{Enter}");
  expect(onPick).toHaveBeenCalledExactlyOnceWith(NEIGHBOR_AVATARS[1]!.id);
  await userEvent.keyboard("{ArrowRight}");
  expect(onPick).toHaveBeenLastCalledWith(NEIGHBOR_AVATARS[2]!.id);
  expect(document.activeElement).toBe(candidates.elements()[2]);
  await userEvent.keyboard("{ArrowDown}");
  expect(onPick).toHaveBeenLastCalledWith(NEIGHBOR_AVATARS[8]!.id);
  expect(document.activeElement).toBe(candidates.elements()[8]);
  await userEvent.keyboard("{Home}");
  expect(onPick).toHaveBeenLastCalledWith(NEIGHBOR_AVATARS[0]!.id);
  expect(document.activeElement).toBe(candidates.elements()[0]);
});

it("lets an occupied character be restyled but only submits a distinct look", async () => {
  await page.viewport(800, 850);
  const create = vi.fn<CreateBotModalProps["onCreate"]>();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CreateBotModal
        open
        onOpenChange={vi.fn()}
        onCreate={create}
        models={[]}
        domainState={makeWorkspaceDomainState()}
      />
    </GTProvider>,
    { router: false },
  );
  const submit = screen.getByRole("button", { name: "Create Bot", exact: true });
  await screen.getByRole("textbox", { name: "Name" }).fill("Aster");
  const editor = screen.getByRole("region", { name: "Appearance" }).element();
  expect(editor.scrollWidth).toBeLessThanOrEqual(editor.clientWidth + 1);
  const surface = editor.closest<HTMLElement>("[data-create-bot]")!;
  const beforeTone = surface.style.getPropertyValue("--ex-neighbor-tone");
  expect(beforeTone).toBeTruthy();
  await screen.getByRole("button", { name: "Mira portrait" }).click();
  expect(surface.style.getPropertyValue("--ex-neighbor-tone")).toBe(
    (editor as HTMLElement).style.getPropertyValue("--ex-neighbor-tone"),
  );
  expect(getComputedStyle(surface).backgroundImage).toContain("radial-gradient");
  expect(document.documentElement.style.getPropertyValue("--ex-neighbor-tone")).toBe("");
  await expect.element(submit).toBeDisabled();
  await expect.element(screen.getByText(/Another Bot uses this look/)).toBeVisible();
  const choose = async (name: string, option: string) => {
    await screen
      .getByRole("group", { name, exact: true })
      .getByRole("button", { name: option, exact: true })
      .click();
  };
  const tabs = screen.getByRole("tablist", { name: "Appearance" }).element();
  const lastTab = screen.getByRole("tab", { name: "Accessories" }).element();
  expect(tabs.scrollWidth).toBeLessThanOrEqual(tabs.clientWidth + 1);
  expect(tabs.getBoundingClientRect().right - lastTab.getBoundingClientRect().right).toBeLessThan(
    6,
  );
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await screen.getByRole("tab", { name: "Hair & skin" }).click();
  await choose("Hairstyle", "Side braid");
  await expect.element(submit).toBeEnabled();
  await screen.getByRole("button", { name: "Reset look" }).click();
  await expect.element(submit).toBeDisabled();
  await choose("Hairstyle", "Side braid");
  await choose("Hair color", "Black");
  await choose("Skin tone", "Deeper");
  await screen.getByRole("tab", { name: /^Outfit\s*5$/ }).click();
  await choose("Clothing", "Winter coat");
  await choose("Outfit color", "Pine");
  await screen.getByRole("tab", { name: "Accessories" }).click();
  await choose("Eyewear", "Round glasses");
  await expect
    .element(
      screen
        .getByRole("group", { name: "Eyewear", exact: true })
        .getByRole("button", { name: "Round glasses", exact: true }),
    )
    .toHaveAttribute("aria-pressed", "true");
  expect(
    screen
      .getByRole("group", { name: "Eyewear", exact: true })
      .element()
      .querySelectorAll('[data-slot="wardrobe-accessory"]').length,
  ).toBe(5);
  await choose("Earrings", "Gold hoops");
  await choose("Hair accessory", "Pearl clip");
  const editorPreview = screen.getByRole("region", { name: "Appearance" }).element();
  editorPreview.querySelector('[data-slot="look-preview"]')?.scrollIntoView({ block: "nearest" });
  await expect
    .poll(() => editorPreview.querySelector("[data-slot=painted-portrait-canvas][data-ready]"))
    .not.toBeNull();
  expect(play).not.toHaveBeenCalled();
  await submit.click();
  expect(create).toHaveBeenCalledTimes(1);
  const { portrait } = create.mock.calls[0]![0];
  if (portrait.kind !== "neighbor") throw new Error("Expected built-in portrait");
  expect(surface.style.getPropertyValue("--ex-neighbor-tone")).toBe(
    neighborTone(lookFromDraft(portrait)),
  );
  expect(lookFromDraft(portrait)).toEqual({
    id: "mira",
    hair: 2,
    hairColor: 2,
    skin: 2,
    outfit: 23,
    color: 12,
    accessories: 1,
    habit: 0,
    ear: 3,
    hat: 2,
  });
});

it("preserves a legacy appearance until an unoccupied replacement is explicitly applied", async () => {
  await page.viewport(380, 780);
  const onPickAvatar = vi.fn();
  const onNameChange = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <BotConfigModal
        open
        onOpenChange={vi.fn()}
        onPickAvatar={onPickAvatar}
        bot={{
          id: "aster",
          displayName: "Aster",
          avatarId: "mira",
          avatar: "look1:mira:0311152",
          modelId: null,
          effortId: null,
          modelReady: false,
          archived: false,
        }}
        occupiedLooks={new Set()}
        models={[]}
        efforts={[]}
        projects={[]}
        globalSkills={{ state: "empty" }}
        projectSkills={{ state: "empty" }}
        persona={{
          self_agreement: {
            body: "",
            revision: "r1",
            updatedLabel: "Today",
            hasPrevious: false,
            history: [],
          },
        }}
        deletionImpact=""
        onNameChange={onNameChange}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        onToggleProjectGrant={vi.fn()}
        onToggleSkill={vi.fn()}
        onRevertPersona={vi.fn()}
        onResetPersona={vi.fn()}
        onArchiveBot={vi.fn()}
        onRestoreBot={vi.fn()}
        onDeleteBot={vi.fn()}
      />
    </GTProvider>,
    { router: false },
  );
  const identity = screen.getByRole("button", { name: "Change avatar" }).element();
  const portrait = identity.querySelector<HTMLElement>('[data-slot="portrait-stage"]')!;
  expect(portrait.offsetWidth).toBe(88);
  expect(portrait.offsetHeight).toBe(88);
  expect(portrait.dataset.shape).toBe("open");
  await screen.getByRole("textbox", { name: "Display name" }).fill("Aster II");
  await screen.getByRole("button", { name: "Change avatar" }).click();
  expect(onNameChange).toHaveBeenCalledExactlyOnceWith("Aster II");
  await expect.element(screen.getByText(/Your saved look stays unchanged/)).toBeVisible();
  const edit = screen
    .getByRole("region", { name: "Appearance" })
    .element()
    .closest<HTMLElement>('[data-relation="edit-look"]')!;
  const savedTone = edit.style.getPropertyValue("--ex-neighbor-tone");
  const mira = screen.getByRole("button", { name: "Mira portrait" }).element() as HTMLButtonElement;
  mira.focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(edit.style.getPropertyValue("--ex-neighbor-tone")).not.toBe(savedTone);
  expect(onPickAvatar).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(document.querySelector('[data-relation="edit-look"][data-neighbor-selection]')).toBeNull();
  expect(onPickAvatar).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Change avatar" }).click();
  const reopened = screen
    .getByRole("region", { name: "Appearance" })
    .element()
    .closest<HTMLElement>('[data-relation="edit-look"]')!;
  expect(reopened.style.getPropertyValue("--ex-neighbor-tone")).toBe(savedTone);
  const apply = screen.getByRole("button", { name: "Apply look" });
  await screen
    .getByRole("group", { name: "Clothing", exact: true })
    .getByRole("button", { name: "Winter coat", exact: true })
    .click();
  await screen.getByRole("tab", { name: "Hair & skin" }).click();
  await screen
    .getByRole("group", { name: "Hairstyle", exact: true })
    .getByRole("button", { name: "Loose long waves", exact: true })
    .click();
  expect(onPickAvatar).not.toHaveBeenCalled();
  await apply.click();
  expect(onPickAvatar).toHaveBeenCalledTimes(1);
  const selected = parseBotLook(onPickAvatar.mock.calls[0]![0])!;
  expect(selected).toMatchObject({ id: "mira", hair: 3, outfit: 23 });
  expect(onPickAvatar.mock.calls[0]![0]).toMatch(/^look4:mira:/);
});

it("guides Chinese readers through changing an occupied portrait in the Create Bot dialog", async () => {
  await page.viewport(820, 1000);
  await using screen = await render(
    <GTProvider locale="zh" translations={{ en: {}, zh }}>
      <CreateBotModal
        open
        onOpenChange={vi.fn()}
        onCreate={vi.fn()}
        models={[]}
        domainState={makeWorkspaceDomainState()}
      />
    </GTProvider>,
    { router: false },
  );
  await screen.getByRole("textbox", { name: "名称" }).fill("Mira");
  await screen.getByRole("button", { name: "Mira 头像" }).click();
  const submit = screen.getByRole("button", { name: "创建 Bot", exact: true });
  await expect.element(submit).toBeDisabled();
  await expect.element(screen.getByText(/已有 Bot 使用这套造型/)).toBeVisible();
  await screen.getByRole("tab", { name: /^服装\s*5$/ }).click();
  await screen
    .getByRole("group", { name: "款式", exact: true })
    .getByRole("button", { name: "亚麻衬衫", exact: true })
    .click();
  await screen
    .getByRole("group", { name: "衣服颜色", exact: true })
    .getByRole("button", { name: "松绿", exact: true })
    .click();
  await expect.element(submit).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "转头看你" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("combobox", { name: "动作" })).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "配饰" }).click();
  await expect.element(screen.getByRole("group", { name: "眼镜", exact: true })).toBeVisible();
});

it("keeps the selected silhouette, color, and identity when switching characters", async () => {
  await page.viewport(800, 850);
  const create = vi.fn<CreateBotModalProps["onCreate"]>();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CreateBotModal open onCreate={create} onOpenChange={vi.fn()} models={[]} />
    </GTProvider>,
    { router: false },
  );
  const choose = async (name: string, option: string) => {
    await screen
      .getByRole("group", { name, exact: true })
      .getByRole("button", { name: option, exact: true })
      .click();
  };
  await screen.getByRole("textbox", { name: "Name" }).fill("Blair");
  await screen.getByRole("button", { name: "Mira portrait" }).click();
  await choose("Clothing", "Knit cardigan");
  await choose("Outfit color", "Pine");
  await screen.getByRole("button", { name: "Noah portrait" }).click();
  await screen.getByRole("tab", { name: "Hair & skin" }).click();
  await choose("Hairstyle", "Short twists");
  await screen.getByRole("tab", { name: /^Outfit\s*5$/ }).click();
  await choose("Clothing", "Denim jacket");
  await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
  const { portrait } = create.mock.calls[0]![0];
  if (portrait.kind !== "neighbor") throw new Error("Expected built-in portrait");
  expect(lookFromDraft(portrait)).toMatchObject({ id: "noah", hair: 2, outfit: 22 });
});
