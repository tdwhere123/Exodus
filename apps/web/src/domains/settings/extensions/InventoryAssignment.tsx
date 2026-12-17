import { observeResize } from "~/ui/dom/observeResize";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { CaretLeft, CaretRight } from "~/ui/icons";
import type { Bots } from "./DocumentAuthoring";

type Bot = NonNullable<Bots>[number];
const mime = "application/x-exodus-inventory-bot";
const DraggedBot = createContext<{ bot: Bot; finish: () => void } | null>(null);

export function PortraitStrip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- controls reflect the measured viewport and the natural width of the portrait list
  useLayoutEffect(() => {
    const el = ref.current;
    const track = el?.firstElementChild;
    if (!el || !(track instanceof HTMLElement)) return;
    const measure = () => setOverflow(track.offsetWidth > el.clientWidth - 10);
    const a = observeResize(el, measure);
    const b = observeResize(track, measure);
    measure();
    return () => {
      a();
      b();
    };
  }, []);
  const gt = useGT();
  function scroll(direction: number) {
    const el = ref.current;
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.8 });
  }
  return (
    <div data-portrait-strip="" data-overflow={overflow ? "" : undefined}>
      <button
        type="button"
        hidden={!overflow}
        aria-label={gt("Previous Bots")}
        onClick={() => scroll(-1)}
      >
        <CaretLeft />
      </button>
      <div data-portrait-scroll="" ref={ref}>
        <div data-portrait-track="">{children}</div>
      </div>
      <button
        type="button"
        hidden={!overflow}
        aria-label={gt("Next Bots")}
        onClick={() => scroll(1)}
      >
        <CaretRight />
      </button>
    </div>
  );
}

export function InventoryAssignment({
  bots,
  selected,
  select,
  children,
}: {
  bots: NonNullable<Bots>;
  selected: BotId | null;
  select: (bot: BotId | null) => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const [drag, setDrag] = useState<BotId | null>(null);
  const current = bots.find((b) => b.botId === drag);
  return (
    <DraggedBot.Provider value={current ? { bot: current, finish: () => setDrag(null) } : null}>
      {bots.length > 0 && (
        <div data-installed-portraits="" role="group" aria-label={gt("Filter by Bot access")}>
          <button type="button" aria-pressed={!selected} onClick={() => select(null)}>
            <T>All installed</T>
          </button>
          <PortraitStrip>
            {bots.map((bot) => (
              <button
                key={bot.botId}
                type="button"
                draggable
                aria-pressed={selected === bot.botId}
                onClick={() => select(selected === bot.botId ? null : bot.botId)}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "copy";
                  event.dataTransfer.setData(mime, bot.botId);
                  setDrag(bot.botId);
                }}
                onDragEnd={() => setDrag(null)}
              >
                <NeighborAvatar name={bot.name} avatar={bot.avatar ?? null} size={32} decorative />
                <bdi>{bot.name}</bdi>
              </button>
            ))}
          </PortraitStrip>
          <small>
            <T>Click to filter. Drag a portrait onto an extension to assign it.</T>
          </small>
        </div>
      )}
      {children}
    </DraggedBot.Provider>
  );
}

export function useInventoryDrop(
  active: readonly BotId[],
  assign?: ((bot: Bot) => void) | undefined,
) {
  const drag = useContext(DraggedBot);
  const [over, setOver] = useState(false);
  const allowed = drag && assign && !active.includes(drag.bot.botId);
  if (!allowed) return {};
  return {
    "data-drop-ready": over ? "over" : "",
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!event.dataTransfer.types.includes(mime)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setOver(true);
    },
    onDragLeave() {
      setOver(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      event.preventDefault();
      setOver(false);
      drag.finish();
      if (event.dataTransfer.getData(mime) === drag.bot.botId) assign(drag.bot);
    },
  };
}
