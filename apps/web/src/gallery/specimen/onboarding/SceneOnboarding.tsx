import "./onboardingSpecimen.css";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";

import {
  getNeighborAvatarById,
  NEIGHBOR_AVATARS,
  type NeighborAvatarId,
} from "~/assets/avatars/avatarCatalog";
import { ProviderAuthDirectory } from "~/domains/settings/providers/ProviderAuthDirectory";
import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import { INSTANT_TRANSITION, PANEL_TRANSITION, SPRING_RING } from "~/ui/motion/motionTokens";
import { PortraitStage, preloadPortraitImages } from "~/ui/motion/PortraitStage";
import { Button } from "~/ui/primitives/button";

import type { SpecimenModelStore, SubProviderId } from "../composer/modelCatalog";
import { pick } from "../i18n/localizedCopy";
import {
  useSpecimenProviderAuth,
  useSpecimenProviderAuthState,
} from "../settings/useSpecimenProviderAuth";
import { GENERATION_NAMES, type SpecimenContext } from "../specimenData";

function readInitialConnected(): Record<SubProviderId, boolean> {
  const query = typeof window === "undefined" ? "" : window.location.search;
  const ready = new URLSearchParams(query).get("ready") === "1";
  return {
    anthropic: ready,
    openai: false,
    google: false,
    custom: false,
  };
}

/**
 * Single-page editorial Welcome sheet with official provider icons
 * and single-accordion click-to-expand progressive disclosure.
 */
export function SceneOnboarding({ context }: { readonly context: SpecimenContext }) {
  const { locale, models, directory } = context;
  const reducedMotion = useReducedMotion() === true;
  const [neighborId, setNeighborId] = useState<NeighborAvatarId>("mira");
  const [customName, setCustomName] = useState<string | null>(null);
  const [onboardingConnected, setOnboardingConnected] =
    useState<Record<SubProviderId, boolean>>(readInitialConnected);
  const providerAuthState = useSpecimenProviderAuthState();
  const onboardingModels: SpecimenModelStore = {
    ...models,
    providerConnected: onboardingConnected,
    onToggleProviderConnection: (providerId) =>
      setOnboardingConnected((prev) => ({ ...prev, [providerId]: !prev[providerId] })),
  };
  const { providerDirectory, providerAuth, initialExpandedProviderId } = useSpecimenProviderAuth(
    onboardingModels,
    locale,
    providerAuthState,
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- preloads neighbor portraits once on mount so switching portraits never flashes
  useEffect(() => {
    preloadPortraitImages(
      NEIGHBOR_AVATARS.flatMap((entry) => [entry.headshot.src, entry.halfBody.src]),
    );
  }, []);

  const entry = getNeighborAvatarById(neighborId) ?? NEIGHBOR_AVATARS[0]!;
  const effectiveName = customName ?? entry.displayName;

  const connectedModels = onboardingModels.catalog.filter(
    (item) =>
      onboardingModels.providerConnected[item.subProvider] &&
      !onboardingModels.hiddenSlugs.includes(item.slug),
  );
  const boundModel = connectedModels[0] ?? null;

  const finishSetup = (withModel: boolean) => {
    const chosenModel = withModel ? boundModel : null;
    if (chosenModel) {
      if (!models.providerConnected[chosenModel.subProvider]) {
        models.onToggleProviderConnection(chosenModel.subProvider);
      }
      models.onSelectModel(chosenModel.slug);
    }
    const targetContactId = directory.profiles[neighborId] ? neighborId : "mira";
    directory.patch(targetContactId, {
      name: effectiveName.trim() || entry.displayName,
      ...(chosenModel ? { modelId: chosenModel.slug } : {}),
    });
    directory.selectContact(targetContactId);
    context.onSceneChange("study-chat");
  };

  return (
    <section
      data-slot="welcome-scene"
      data-testid="specimen-onboarding"
      aria-label={pick({ zh: "欢迎来到 Exodus", en: "Welcome to Exodus" }, locale)}
    >
      <div data-slot="welcome-sheet">
        <div data-slot="welcome-wordmark">
          <ExodusWordmark variant="l2" size="compact" />
        </div>

        <h1 data-slot="welcome-title">
          {pick({ zh: "欢迎来到 Exodus", en: "Welcome to Exodus" }, locale)}
        </h1>
        <p data-slot="welcome-subtitle">
          {pick(
            {
              zh: "挑一位常驻书房的邻居，点选一处思考来源即可开始。",
              en: "Meet your first neighbor and connect a model source to start.",
            },
            locale,
          )}
        </p>

        <div data-slot="welcome-bands">
          <section
            aria-label={pick({ zh: "邻居", en: "Neighbor" }, locale)}
            data-slot="welcome-band"
          >
            <h2 data-slot="welcome-band-label">{pick({ zh: "邻居", en: "Neighbor" }, locale)}</h2>
            <div data-slot="welcome-band-body">
              <div data-slot="welcome-neighbor-head">
                <div data-slot="welcome-portrait-naked" data-ex-avatar-stage="">
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.div
                      key={entry.id}
                      initial={reducedMotion ? false : { opacity: 0, y: 4, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -3, scale: 0.98 }}
                      transition={reducedMotion ? INSTANT_TRANSITION : PANEL_TRANSITION}
                    >
                      <PortraitStage
                        src={entry.halfBody.src}
                        variant="half-body"
                        height={80}
                        opticalCenter={entry.halfBody.opticalCenter}
                        fallbackLabel={entry.displayName}
                      />
                    </motion.div>
                  </AnimatePresence>
                </div>

                <div data-slot="welcome-identity-fields">
                  <div data-slot="welcome-name-line">
                    <input
                      type="text"
                      value={effectiveName}
                      onChange={(event) => setCustomName(event.target.value)}
                      aria-label={pick({ zh: "邻居称呼", en: "Neighbor name" }, locale)}
                      data-slot="welcome-name-input"
                    />
                  </div>
                  <span data-slot="welcome-neighbor-meta">
                    {pick(GENERATION_NAMES[entry.generation], locale)}
                  </span>
                </div>
              </div>

              <div
                role="group"
                aria-label={pick({ zh: "选择邻居肖像", en: "Choose neighbor portrait" }, locale)}
                data-slot="welcome-avatar-row"
              >
                {NEIGHBOR_AVATARS.map((candidate) => {
                  const selected = candidate.id === entry.id;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      data-slot="welcome-avatar-btn"
                      data-ex-avatar-stage=""
                      data-testid={`onboarding-neighbor-${candidate.id}`}
                      aria-label={candidate.displayName}
                      aria-pressed={selected}
                      onClick={() => {
                        setNeighborId(candidate.id);
                        setCustomName(null);
                      }}
                    >
                      {selected ? (
                        <motion.span
                          aria-hidden="true"
                          layoutId="welcome-neighbor-ring"
                          data-sp="neighbor-ring"
                          transition={reducedMotion ? INSTANT_TRANSITION : SPRING_RING}
                        />
                      ) : null}
                      <PortraitStage
                        src={candidate.headshot.src}
                        size={26}
                        shape="soft-round"
                        opticalCenter={candidate.headshot.opticalCenter}
                        fallbackLabel={candidate.displayName}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section
            aria-label={pick({ zh: "思考来源", en: "Models" }, locale)}
            data-slot="welcome-band"
          >
            <h2 data-slot="welcome-band-label">{pick({ zh: "思考来源", en: "Models" }, locale)}</h2>
            <div data-slot="welcome-band-body">
              <ProviderAuthDirectory
                items={providerDirectory}
                auth={providerAuth}
                mode="onboarding"
                initialExpandedProviderId={initialExpandedProviderId}
              />
            </div>
          </section>
        </div>

        <footer data-slot="welcome-footer">
          {boundModel ? (
            <span />
          ) : (
            <button
              type="button"
              data-slot="plain-text-action"
              data-testid="onboarding-skip-models"
              onClick={() => finishSetup(false)}
            >
              {pick({ zh: "暂不连接，先逛逛书房", en: "Skip for now" }, locale)}
            </button>
          )}

          <div data-slot="welcome-footer-right">
            <span data-slot="welcome-ready-hint" data-ready={boundModel ? "" : undefined}>
              {boundModel
                ? pick({ zh: "已就绪 · {model}", en: "Ready · {model}" }, locale).replace(
                    "{model}",
                    boundModel.name,
                  )
                : null}
            </span>

            <Button
              size="default"
              variant="default"
              className="min-w-19"
              data-testid="onboarding-enter-study"
              onClick={() => finishSetup(Boolean(boundModel))}
            >
              {pick({ zh: "开始", en: "Start" }, locale)}
            </Button>
          </div>
        </footer>

        <p data-slot="welcome-local-note">
          {pick(
            {
              zh: "凭证仅加密保存在本机 Pi 运行时，不经过外部中转。",
              en: "Credentials stay encrypted in your local Pi runtime.",
            },
            locale,
          )}
        </p>
      </div>
    </section>
  );
}
