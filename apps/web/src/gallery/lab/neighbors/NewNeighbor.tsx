import { useId, useState } from "react";
import {
  getNeighborAvatarById,
  type NeighborAvatarEntry,
  type NeighborAvatarId,
} from "~/assets/avatars/avatarCatalog";
import {
  CreationActions,
  OptionPicker,
  PortraitPicker,
  RelationDialog,
} from "~/domains/relations/bot-config/CreateBotModal";
import { Input } from "~/ui/primitives/input";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { LabComposer, useLabConversation } from "../LabComposer";
import { useScene } from "../labScene";
import "./newNeighbor.css";

export function FirstMeeting({
  locale,
  islandId,
  documentPanel,
}: {
  locale: SpecimenLocale;
  islandId: string;
  documentPanel: boolean;
}) {
  const { target, firstMeeting, playback } = useLabConversation();
  if (!firstMeeting || !playback) return null;
  const name = target.targetLabel;
  return (
    <div data-desk-chat="" data-document-window={documentPanel || undefined}>
      <div data-chat-window="">
        <div data-first-meeting="">
          <div>
            {!documentPanel && (
              <button
                type="button"
                aria-haspopup="dialog"
                popoverTarget={islandId + "-" + target.botId}
                aria-label={pick(
                  { zh: name + " 的伴侣小卡", en: name + " companion card" },
                  locale,
                )}
              >
                <img src={firstMeeting.portraitSrc} alt="" />
              </button>
            )}
            <h2>{pick({ zh: "你好，我是" + name + "。", en: "Hi, I’m " + name + "." }, locale)}</h2>
            <p>
              {pick({ zh: "我该怎么称呼你？", en: "What would you like me to call you?" }, locale)}
            </p>
          </div>
          <LabComposer
            inPanel={documentPanel}
            locale={locale}
            clock={playback.clock}
            script={playback.script}
          />
        </div>
      </div>
    </div>
  );
}

export function NewNeighbor({
  locale,
  onCancel,
  onCreate,
}: {
  locale: SpecimenLocale;
  onCancel: () => void;
  onCreate: (name: string, portrait: NeighborAvatarEntry, modelId: string) => void;
}) {
  const { models } = useLabConversation();
  const { fixtures } = useScene();
  const [name, setName] = useState("");
  const [portrait, setPortrait] = useState<NeighborAvatarId>("ada");
  const [modelId, setModelId] = useState<string | null>(null);
  const nameId = useId();
  const avatar = getNeighborAvatarById(portrait)!;
  const { available } = fixtures.modelDefaults(models);
  // Title/Git generation settings never change a neighbor's conversation model.
  const defaultModel = available[0];
  const options = available
    .filter((m) => m !== defaultModel)
    .map((m) => ({ id: m.slug, name: m.name }));
  const override = options.find((option) => option.id === modelId);
  const selectedModel = override?.id ?? defaultModel?.slug;
  return (
    <RelationDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      heading={pick({ zh: "新建邻伴", en: "New neighbor" }, locale)}
    >
      <form
        data-relation="relation-form"
        data-new-neighbor=""
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && selectedModel) onCreate(name.trim(), avatar, selectedModel);
        }}
      >
        <div data-relation="relation-body">
          <img data-meeting-portrait="" src={avatar.halfBody.src} alt="" />
          <PortraitPicker selected={portrait} onPick={setPortrait} />
          <div data-neighbor-fields="">
            <div data-relation="relation-field">
              <label htmlFor={nameId}>{pick({ zh: "名字", en: "Name" }, locale)}</label>
              <Input
                id={nameId}
                required
                placeholder={pick({ zh: "给邻伴起个名字", en: "Name your neighbor" }, locale)}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <OptionPicker
              label={pick({ zh: "默认模型", en: "Default model" }, locale)}
              options={options}
              value={override?.id ?? null}
              onChange={setModelId}
              disabled={!defaultModel}
              emptyLabel={
                defaultModel?.name ??
                pick({ zh: "暂无可用模型", en: "No available models" }, locale)
              }
            />
          </div>
        </div>
        <CreationActions
          onCancel={onCancel}
          disabled={!name.trim() || !selectedModel}
          label={pick({ zh: "创建并见面", en: "Create and meet" }, locale)}
        />
      </form>
    </RelationDialog>
  );
}
