import { T } from "gt-react";
import { NEIGHBOR_AVATARS, type NeighborAvatarEntry } from "~/assets/avatars/avatarCatalog";

import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import { COPY, GENERATION_NAMES, type SpecimenContext } from "./specimenData";
import { pick } from "./i18n/localizedCopy";

const GENERATIONS = ["young", "middle", "senior"] as const;
const HALF_BODY_HEIGHT = 156;

function NeighborCard({ entry }: { readonly entry: NeighborAvatarEntry }) {
  const halfBodyWidth = Math.round(
    (entry.halfBody.width / entry.halfBody.height) * HALF_BODY_HEIGHT,
  );
  return (
    <article data-sp="bench-card" data-testid={`specimen-bench-${entry.id}`}>
      <div data-sp="bench-canvas">
        <span data-sp="bench-stage" data-ex-avatar-stage="">
          <img src={entry.halfBody.src} alt="" width={halfBodyWidth} height={HALF_BODY_HEIGHT} />
        </span>
        <span data-sp="bench-scale">156</span>
      </div>
      <div data-sp="bench-rail">
        <span data-sp="bench-head" data-ex-avatar-stage="" data-size="32">
          <img src={entry.headshot.src} alt="" />
        </span>
        <span data-sp="bench-name">{entry.displayName}</span>
        <span data-sp="bench-scale">32</span>
      </div>
      <div data-sp="bench-surface">
        <span data-sp="bench-head" data-ex-avatar-stage="" data-size="44">
          <img src={entry.headshot.src} alt="" />
        </span>
        <code data-sp="bench-slug">{entry.slug}</code>
        <span data-sp="bench-scale">44</span>
      </div>
    </article>
  );
}

export function SceneNeighborBench({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  return (
    <div data-sp="bench">
      <section data-sp="wordmark-bench" aria-labelledby="wordmark-bench-title">
        <h2 id="wordmark-bench-title">
          <T>L2 · Cursiva</T>
        </h2>
        <div data-sp="ink-sample">
          <ExodusWordmark size="compact" />
          <ExodusWordmark size="display" />
        </div>
      </section>
      <header data-sp="bench-header">
        <h1>{pick(COPY.benchTitle, locale)}</h1>
        <p>{pick(COPY.benchHint, locale)}</p>
      </header>
      {GENERATIONS.map((generation) => (
        <section
          key={generation}
          data-sp="bench-group"
          aria-label={pick(GENERATION_NAMES[generation], locale)}
        >
          <h2>{pick(GENERATION_NAMES[generation], locale)}</h2>
          <div data-sp="bench-grid">
            {NEIGHBOR_AVATARS.filter((entry) => entry.generation === generation).map((entry) => (
              <NeighborCard key={entry.id} entry={entry} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
