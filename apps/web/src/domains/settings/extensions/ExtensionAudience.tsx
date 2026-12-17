import { PortraitStrip } from "./InventoryAssignment";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { Check } from "~/ui/icons";
import type { Bots } from "./DocumentAuthoring";

const transferType = "application/x-exodus-extension-bot";
export function ExtensionAudience({
  title,
  bots,
  active,
  disabled,
  withdrawn,
  beforeInstall,
  chosen,
  onChange,
}: {
  title: string;
  bots: Bots;
  active: readonly BotId[];
  disabled: boolean;
  withdrawn?: boolean;
  beforeInstall?: boolean;
  chosen?: BotId | null;
  onChange: (id: BotId, enabled: boolean) => void;
}) {
  const gt = useGT();
  const [dragging, setDragging] = useState<BotId | null>(null);
  const source = bots?.find((bot) => bot.botId === dragging);
  return (
    <section
      data-view-picture=""
      data-extension-audience=""
      data-dragging={source ? "" : undefined}
      aria-label={gt("Bot access")}
    >
      <div data-audience-paper="">
        {bots === null ? (
          <T>Bot list unavailable</T>
        ) : !bots.length ? (
          <T>No active Bots</T>
        ) : (
          <>
            <div data-audience-portraits="">
              <PortraitStrip>
                {bots.map(({ botId, name, avatar }) => {
                  const granted = active.includes(botId);
                  const locked = disabled || !!(withdrawn && !granted);
                  return (
                    <button
                      key={botId}
                      type="button"
                      aria-pressed={beforeInstall ? chosen === botId : granted}
                      disabled={locked}
                      data-candidate={beforeInstall && chosen === botId ? "" : undefined}
                      draggable={!locked && !granted}
                      aria-label={
                        beforeInstall
                          ? gt("Choose {name} for installation", { name })
                          : granted
                            ? gt("Revoke access for {name}", { name })
                            : gt("Allow {name}", { name })
                      }
                      onClick={() => onChange(botId, !granted)}
                      onDragStart={(event) => {
                        if (locked || granted) {
                          event.preventDefault();
                          return;
                        }
                        event.dataTransfer.effectAllowed = "copy";
                        event.dataTransfer.setData(transferType, botId);
                        setDragging(botId);
                      }}
                      onDragEnd={() => setDragging(null)}
                    >
                      <span>
                        <NeighborAvatar size={40} name={name} avatar={avatar ?? null} decorative />
                        {granted && (
                          <i>
                            <Check size={10} weight="bold" aria-hidden="true" />
                          </i>
                        )}
                      </span>
                      <bdi>{name}</bdi>
                    </button>
                  );
                })}
              </PortraitStrip>
            </div>
            <div
              data-audience-target=""
              onDragOver={(event) => {
                if (
                  source &&
                  !disabled &&
                  !withdrawn &&
                  event.dataTransfer.types.includes(transferType)
                ) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(null);
                if (
                  source &&
                  !disabled &&
                  !withdrawn &&
                  !active.includes(source.botId) &&
                  event.dataTransfer.getData(transferType) === source.botId
                )
                  onChange(source.botId, true);
              }}
            >
              <strong>{title}</strong>
              <span>
                {beforeInstall
                  ? gt("Choose a portrait, then review the version and permissions below.")
                  : source
                    ? gt("Drop here to allow {name}", { name: source.name })
                    : withdrawn || disabled
                      ? gt("Bot access")
                      : gt(
                          "Select a portrait or drag it here to grant access. Select again to revoke.",
                        )}
              </span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
