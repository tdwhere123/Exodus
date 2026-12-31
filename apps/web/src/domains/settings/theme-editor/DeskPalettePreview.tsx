import {
  paletteLabel as pick,
  type PaletteLocale,
  type swatchProps,
} from "~/appearance/deskPalette";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import { ExtensionMark } from "~/ui/brand/ExtensionMark";
import {
  CaretDown,
  ComposerSend,
  DictationWave,
  DotsThree,
  FileText,
  Gear,
  House,
  MagnifyingGlass,
  Paperclip,
  Plus,
  UserCircle,
  SidebarSimple,
} from "~/ui/icons";
import "./deskPalettePreview.css";

const neighbors = [
  {
    avatar: "mira",
    zh: "小满",
    en: "Mira",
    excerpt: { zh: "湖畔手记的配文", en: "Lake captions" },
  },
  {
    avatar: "xi",
    zh: "青禾",
    en: "Xi",
    excerpt: { zh: "周六去河边走走", en: "A walk by the river" },
  },
  {
    avatar: "ellis",
    zh: "远山",
    en: "Ellis",
    excerpt: { zh: "读完了你借的书", en: "I finished your book." },
  },
] as const;

// A sample scene inherits the active workspace's type and ink without opening a session.
export function DeskPalettePreview({
  locale,
  swatch,
}: {
  locale: PaletteLocale;
  swatch: ReturnType<typeof swatchProps> | null;
}) {
  const name = neighbors[0][locale];
  const title = pick({ zh: "湖畔手记", en: "Lake notes" }, locale);
  const caption = pick(
    {
      zh: "山还是蓝的，湖面已经有了光。",
      en: "The hills are still blue, but the lake has caught the light.",
    },
    locale,
  );
  return (
    <div data-preview-frame="" aria-hidden="true">
      <div data-desk-preview="" {...swatch}>
        <div data-preview-bar="">
          <SidebarSimple size={14} />
          <ExodusWordmark decorative />
          <span>
            <House size={11} />
            {pick({ zh: "默认", en: "Default" }, locale)}
            <CaretDown size={9} />
          </span>
          <SidebarSimple size={14} />
        </div>
        <div data-preview-rail="">
          <MagnifyingGlass size={14} />
          <div data-preview-heading="">
            {pick({ zh: "邻伴", en: "Neighbors" }, locale)}
            <Plus size={12} />
          </div>
          {neighbors.map((bot) => (
            <div key={bot.avatar} data-preview-contact={bot === neighbors[0] ? "current" : ""}>
              <NeighborAvatar avatar={bot.avatar} name={bot[locale]} size={26} decorative />
              <div data-preview-label="">
                {bot[locale]}
                <p>{pick(bot.excerpt, locale)}</p>
              </div>
            </div>
          ))}
          <div data-preview-shortcuts="">
            <UserCircle size={17} />
            <Gear size={14} />
            <ExtensionMark size={14} />
          </div>
        </div>
        <div data-preview-chat="">
          <div data-preview-person="">
            <NeighborAvatar avatar={neighbors[0].avatar} name={name} size={26} decorative />
            <strong>{name}</strong>
            <DotsThree size={14} />
          </div>
          <span>
            {pick(
              { zh: "帮我挑一句，放在照片下面。", en: "Which line would you put under the photo?" },
              locale,
            )}
          </span>
          <p>
            {pick(
              { zh: "我喜欢你那天清晨写的这句。", en: "I like the line you wrote that morning." },
              locale,
            )}
            <br />
            {caption}
          </p>
          <div data-preview-input="">
            {pick({ zh: "把它留在第一页吧", en: "Let’s keep it on the first page" }, locale)}
            <div>
              <Paperclip size={14} />
              <DictationWave size={14} />
              <span>
                <ComposerSend size={13} />
              </span>
            </div>
          </div>
        </div>
        <div data-preview-page="">
          <div data-preview-heading="">
            <FileText size={12} />
            <span>{title}.md</span>
            <Plus size={12} />
            <DotsThree size={13} />
          </div>
          <strong>{title}</strong>
          <div data-preview-painting="" />
          <p>{caption}</p>
        </div>
      </div>
    </div>
  );
}
