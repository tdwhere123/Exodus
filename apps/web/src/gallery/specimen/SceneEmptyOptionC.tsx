import {
  getNeighborAvatarById,
  NEIGHBOR_AVATARS,
  type NeighborAvatarId,
} from "~/assets/avatars/avatarCatalog";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";

import { PANEL_TRANSITION, SPRING_RING } from "~/ui/motion/motionTokens";
import { PortraitStage, preloadPortraitImages } from "~/ui/motion/PortraitStage";

import { SpecimenComposer } from "./composer/SpecimenComposer";

import { COPY, type SpecimenContext } from "./specimenData";
import { pick } from "./i18n/localizedCopy";

const PORTRAIT_HEIGHT = 160;

/** Option C: a small centered half-body above a short greeting, the composer floating below. */
function FirstMeeting({
  context,
  neighborId,
  onNeighborChange,
}: {
  readonly context: SpecimenContext;
  readonly neighborId: NeighborAvatarId;
  readonly onNeighborChange: (id: NeighborAvatarId) => void;
}) {
  const { locale } = context;
  const entry = getNeighborAvatarById(neighborId)!;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- preloads neighbor portraits once on mount so switching chips never flashes
  useEffect(() => {
    preloadPortraitImages(NEIGHBOR_AVATARS.flatMap((a) => [a.headshot.src, a.halfBody.src]));
  }, []);

  return (
    <div data-sp="first" data-testid="specimen-first-meeting">
      <div data-sp="first-center">
        <div data-sp="first-stage" data-ex-avatar-stage="">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={entry.id}
              initial={{ opacity: 0, y: 8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={PANEL_TRANSITION}
            >
              <PortraitStage
                src={entry.halfBody.src}
                variant="half-body"
                height={PORTRAIT_HEIGHT}
                opticalCenter={entry.halfBody.opticalCenter}
                fallbackLabel={entry.displayName}
              />
            </motion.div>
          </AnimatePresence>
        </div>
        <h1 data-sp="first-greeting">
          {pick(COPY.emptyGreeting, locale).replace("{name}", entry.displayName)}
        </h1>
        <p data-sp="first-subtitle">{pick(COPY.emptySubtitle, locale)}</p>
        <div data-sp="neighbor-strip" role="group" aria-label={pick(COPY.meetNeighbor, locale)}>
          <span aria-hidden data-sp="neighbor-strip-label">
            {pick(COPY.meetNeighbor, locale)}
          </span>
          <div data-sp="neighbor-strip-row">
            {NEIGHBOR_AVATARS.map((candidate) => {
              const selected = candidate.id === entry.id;
              return (
                <button
                  key={candidate.id}
                  type="button"
                  data-sp="neighbor-chip"
                  data-ex-avatar-stage=""
                  aria-label={candidate.displayName}
                  aria-pressed={selected}
                  data-testid={`specimen-neighbor-${candidate.id}`}
                  onClick={() => onNeighborChange(candidate.id)}
                >
                  {selected ? (
                    <motion.span
                      aria-hidden
                      layoutId="specimen-neighbor-ring"
                      data-sp="neighbor-ring"
                      transition={SPRING_RING}
                    />
                  ) : null}
                  <PortraitStage
                    src={candidate.headshot.src}
                    size={32}
                    shape="soft-round"
                    opticalCenter={candidate.headshot.opticalCenter}
                    fallbackLabel={candidate.displayName}
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div
        data-sp="composer-dock first-dock"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-4 flex flex-col items-center px-5 pb-4.5 [&>:not([data-sp~='veil'])]:pointer-events-auto"
      >
        <SpecimenComposer
          context={{ ...context, queuePaused: false }}
          recipientName={entry.displayName}
        />
      </div>
    </div>
  );
}

export function SceneEmptyOptionC({ context }: { readonly context: SpecimenContext }) {
  const [neighborId, setNeighborId] = useState<NeighborAvatarId>("mira");
  return (
    <FirstMeeting context={context} neighborId={neighborId} onNeighborChange={setNeighborId} />
  );
}
