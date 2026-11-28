import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import { NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";

import { SpecimenComposer } from "./SpecimenComposer";
import { SpecimenShell } from "./SpecimenShell";
import { COPY, neighbor, pick, type SpecimenContext } from "./specimenData";

const PORTRAIT_HEIGHT = 156;
const PORTRAIT_TRANSITION = { duration: 0.2, ease: [0.22, 0.61, 0.36, 1] } as const;

/** Option C: a small centered half-body above a short greeting, the composer floating below. */
export function FirstMeeting({
  context,
  neighborId,
  onNeighborChange,
}: {
  readonly context: SpecimenContext;
  readonly neighborId: NeighborAvatarId;
  readonly onNeighborChange: (id: NeighborAvatarId) => void;
}) {
  const { locale } = context;
  const entry = neighbor(neighborId);
  const portraitWidth = Math.round(
    (entry.halfBody.width / entry.halfBody.height) * PORTRAIT_HEIGHT,
  );
  return (
    <div data-sp="first" data-testid="specimen-first-meeting">
      <div data-sp="first-center">
        <div data-sp="first-stage" data-ex-avatar-stage="">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.img
              key={entry.id}
              src={entry.halfBody.src}
              alt=""
              width={portraitWidth}
              height={PORTRAIT_HEIGHT}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={PORTRAIT_TRANSITION}
            />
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
            {NEIGHBOR_AVATARS.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                data-sp="neighbor-chip"
                data-ex-avatar-stage=""
                aria-label={candidate.displayName}
                aria-pressed={candidate.id === entry.id}
                data-testid={`specimen-neighbor-${candidate.id}`}
                onClick={() => onNeighborChange(candidate.id)}
              >
                <img src={candidate.headshot.src} alt="" />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div data-sp="composer-dock first-dock">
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
    <SpecimenShell context={context} contactId={neighborId} onContactChange={setNeighborId}>
      <FirstMeeting context={context} neighborId={neighborId} onNeighborChange={setNeighborId} />
    </SpecimenShell>
  );
}
