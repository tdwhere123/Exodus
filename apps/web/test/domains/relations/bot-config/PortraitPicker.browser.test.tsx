import { formatBotLook, parseBotLook } from "@exodus/contracts/bot";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

it("keeps 12 portraits centered, selects with the keyboard, and preserves the labeled fallback", async () => {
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
  expect(candidates.elements()).toHaveLength(12);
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
  await screen.getByRole("button", { name: "Mira portrait" }).click();
  await expect.element(submit).toBeDisabled();
  await expect.element(screen.getByText(/Another Bot uses this look/)).toBeVisible();
  const choose = async (name: string, option: string) => {
    await screen.getByRole("combobox", { name }).click();
    await screen.getByRole("option", { name: option, exact: true }).click();
  };
  const tabs = screen.getByRole("tablist", { name: "Appearance" }).element();
  const lastTab = screen.getByRole("tab", { name: "Accessories" }).element();
  expect(tabs.scrollWidth).toBeLessThanOrEqual(tabs.clientWidth + 1);
  expect(tabs.getBoundingClientRect().right - lastTab.getBoundingClientRect().right).toBeLessThan(
    6,
  );
  await expect.element(screen.getByRole("checkbox", { name: "Brooch" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("combobox", { name: "Action" })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Looks up from a book")).toBeVisible();
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await screen.getByRole("button", { name: "Replay action" }).click();
  await expect.poll(() => play.mock.instances.length).toBeGreaterThan(0);
  await expect.element(submit).toBeDisabled();
  await screen.getByRole("tab", { name: "Hair & skin" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Facial hair" }))
    .not.toBeInTheDocument();
  await choose("Hairstyle", "Side sweep");
  await expect.element(submit).toBeEnabled();
  await screen.getByRole("button", { name: "Reset look" }).click();
  await expect.element(screen.getByText("Looks up from a book")).toBeVisible();
  await expect.element(submit).toBeDisabled();
  await choose("Hairstyle", "Side sweep");
  await choose("Hair color", "Silver");
  await choose("Skin tone", "Deeper");
  await screen.getByRole("tab", { name: /^Outfit\s*3$/ }).click();
  await choose("Clothing", "Pinafore dress");
  await choose("Outfit color", "Teal");
  await screen.getByRole("tab", { name: "Accessories" }).click();
  await choose("Eyewear", "Round glasses");
  await screen.getByRole("checkbox", { name: "Hair clip" }).click();
  await submit.click();
  expect(create).toHaveBeenCalledTimes(1);
  const { portrait } = create.mock.calls[0]![0];
  if (portrait.kind !== "neighbor") throw new Error("Expected a built-in portrait");
  const look = lookFromDraft(portrait);
  expect(look).toEqual({
    id: "mira",
    hair: 2,
    hairColor: 3,
    skin: 2,
    outfit: 17,
    color: 1,
    accessories: 5,
    habit: 0,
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
        occupiedLooks={new Set(["look3:mira:031i1700000"])}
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
  await screen.getByRole("textbox", { name: "Display name" }).fill("Aster II");
  await screen.getByRole("button", { name: "Change avatar" }).click();
  expect(onNameChange).toHaveBeenCalledExactlyOnceWith("Aster II");
  await expect.element(screen.getByText(/Your saved look stays unchanged/)).toBeVisible();
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(onPickAvatar).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Change avatar" }).click();
  const apply = screen.getByRole("button", { name: "Apply look" });
  await screen.getByRole("combobox", { name: "Clothing" }).click();
  await screen.getByRole("option", { name: "Daisy blouse" }).click();
  await screen.getByRole("tab", { name: "Hair & skin" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Hair color" }))
    .toHaveTextContent("Silver");
  const editor = screen.getByRole("region", { name: "Appearance" }).element();
  expect(editor.scrollWidth).toBeLessThanOrEqual(editor.clientWidth + 1);
  await screen.getByRole("tab", { name: "Accessories" }).click();
  await screen.getByRole("checkbox", { name: "Brooch" }).click();
  await expect.element(screen.getByText(/Another Bot uses this look/)).toBeVisible();
  await expect.element(apply).toBeDisabled();
  expect(onPickAvatar).not.toHaveBeenCalled();
  await screen.getByRole("checkbox", { name: "Hair clip" }).click();
  await apply.click();
  expect(onPickAvatar).toHaveBeenCalledExactlyOnceWith("look3:mira:031i1300000");
  await expect.element(apply).not.toBeInTheDocument();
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
  await screen.getByRole("tab", { name: /^服装\s*3$/ }).click();
  await screen.getByRole("combobox", { name: "款式" }).click();
  await screen.getByRole("option", { name: "小雏菊衬衫" }).click();
  await screen.getByRole("combobox", { name: "衣服颜色" }).click();
  await screen.getByRole("option", { name: "青绿" }).click();
  await expect.element(submit).toBeEnabled();
  await expect.element(screen.getByText("阅读抬眼")).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "动作" })).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "配饰" }).click();
  const eyewear = screen.getByRole("combobox", { name: "眼镜" });
  await eyewear.click();
  await screen.getByRole("option", { name: "圆框眼镜", exact: true }).click();
  await expect.element(eyewear).toHaveTextContent("圆框眼镜");
});

it("keeps compatible styling when switching characters and clears details that no longer fit", async () => {
  await page.viewport(800, 850);
  const create = vi.fn<CreateBotModalProps["onCreate"]>();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CreateBotModal open onCreate={create} onOpenChange={vi.fn()} models={[]} />
    </GTProvider>,
    { router: false },
  );
  const choose = async (name: string, option: string) => {
    await screen.getByRole("combobox", { name }).click();
    await screen.getByRole("option", { name: option, exact: true }).click();
  };
  await screen.getByRole("textbox", { name: "Name" }).fill("Blair");
  await screen.getByRole("button", { name: "Noah portrait" }).click();
  await choose("Clothing", "Breton sweater");
  await choose("Outfit color", "Pine");
  await expect.element(screen.getByText("Listens to a record")).toBeVisible();
  await screen.getByRole("tab", { name: "Hair & skin" }).click();
  await choose("Facial hair", "Short beard");
  await choose("Hair color", "Blue-black");
  await screen.getByRole("tab", { name: "Accessories" }).click();
  await choose("Eyewear", "Dark square");
  await expect.element(screen.getByRole("combobox", { name: "Earrings" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("combobox", { name: "Headwear" }))
    .toHaveTextContent("Amber headphones");
  await choose("Headwear", "Teal headphones");
  await expect.element(screen.getByRole("combobox", { name: "Earrings" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Theo portrait" }).click();
  await expect.element(screen.getByRole("combobox", { name: "Eyewear" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("checkbox", { name: "Gold frames" })).toBeChecked();
  await screen.getByRole("button", { name: "Clara portrait" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Headwear" }))
    .toHaveTextContent("None");
  await expect
    .element(screen.getByRole("combobox", { name: "Earrings" }))
    .toHaveTextContent("None");
  await choose("Headwear", "Pencil");
  await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
  const { portrait } = create.mock.calls[0]![0];
  if (portrait.kind !== "neighbor") throw new Error("Expected a built-in portrait");
  expect(lookFromDraft(portrait)).toEqual({
    id: "clara",
    hair: 0,
    hairColor: 10,
    skin: 0,
    outfit: 17,
    color: 12,
    accessories: 1,
    habit: 0,
    hat: 8,
  });
});

it("keeps the same portrait token through preview, replay and submission", async () => {
  await page.viewport(800, 850);
  const create = vi.fn<CreateBotModalProps["onCreate"]>();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CreateBotModal open onCreate={create} onOpenChange={vi.fn()} models={[]} />
    </GTProvider>,
    { router: false },
  );
  const editor = screen.getByRole("region", { name: "Appearance" }).element();
  const preview = () => new URL(editor.querySelector("img")!.src).hash.slice(1);
  await screen.getByRole("textbox", { name: "Name" }).fill("Aster");
  await screen.getByRole("button", { name: "Xi portrait" }).click();
  await screen.getByRole("combobox", { name: "Clothing" }).click();
  await screen.getByRole("option", { name: "Plaid shirt" }).click();
  await expect.element(screen.getByText("Looks back, chin in hand")).toBeVisible();
  const selected = preview();
  expect(parseBotLook(selected)).toMatchObject({ id: "xi", outfit: 18, habit: 0 });
  await screen.getByRole("button", { name: "Replay action" }).click();
  expect(preview()).toBe(selected);
  await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
  const { portrait } = create.mock.calls[0]![0];
  if (portrait.kind !== "neighbor") throw new Error("Expected a built-in portrait");
  expect(formatBotLook(lookFromDraft(portrait))).toBe(selected);
});

it("labels each sitter's native gesture and two tailored garments in Chinese", async () => {
  await page.viewport(820, 960);
  await using screen = await render(
    <GTProvider locale="zh" translations={{ en: {}, zh }}>
      <CreateBotModal open onCreate={vi.fn()} onOpenChange={vi.fn()} models={[]} />
    </GTProvider>,
    { router: false },
  );
  for (const [name, gesture, first, second] of [
    ["Xi", "托腮回眸", "工坊围裙", "格纹衬衫"],
    ["Noah", "听唱片", "海魂毛衣", "雪花提花衫"],
    ["Mira", "阅读抬眼", "背带裙", "小雏菊衬衫"],
    ["Finn", "拍照", "细条纹西装", "方格呢外套"],
    ["Theo", "画速写", "画室围裙", "拼肩工装"],
    ["Ada", "吹泡泡", "田园格衫", "樱桃印花衫"],
    ["Arun", "抱着小猫", "菱格背心", "滚边马甲"],
    ["Clara", "捧杯抬头", "丝带领衫", "碎花茶裙"],
    ["Lan", "转纸风车", "格纹围巾", "枝叶绣披巾"],
    ["Ellis", "弹尤克里里", "西部拼肩衫", "竖纹衬衫"],
    ["Nila", "逗小鸟", "藤叶绣开衫", "提花开衫"],
    ["Hugo", "观星", "绞花毛衣", "山纹毛衣"],
  ] as const) {
    await screen.getByRole("button", { name: `${name} 头像` }).click();
    await expect.element(screen.getByText(gesture)).toBeVisible();
    await screen.getByRole("combobox", { name: "款式" }).click();
    await expect.element(screen.getByRole("option", { name: first, exact: true })).toBeVisible();
    await screen.getByRole("option", { name: second, exact: true }).click();
    await expect.element(screen.getByRole("combobox", { name: "款式" })).toHaveTextContent(second);
  }
});
