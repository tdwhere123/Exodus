import { useState } from "react";
import {
  createCustomModelEntry,
  INITIAL_FAVORITE_SLUGS,
  INITIAL_HIDDEN_SLUGS,
  INITIAL_PROVIDER_CONNECTED,
  INITIAL_SPECIMEN_MODELS,
  type SpecimenModelEntry,
  type SubProviderId,
  type SpecimenModelStore,
} from "./modelCatalog";

type GalleryModelCatalog = Omit<
  SpecimenModelStore,
  "activeSlug" | "effortId" | "onSelectModel" | "onSelectEffort" | "effortDisplay"
>;

export function useGalleryModelCatalog(): GalleryModelCatalog {
  const [catalog, setCatalog] = useState<readonly SpecimenModelEntry[]>(INITIAL_SPECIMEN_MODELS);
  const [favoriteSlugs, setFavoriteSlugs] = useState<readonly string[]>(INITIAL_FAVORITE_SLUGS);
  const [hiddenSlugs, setHiddenSlugs] = useState<readonly string[]>(INITIAL_HIDDEN_SLUGS);
  const [providerConnected, setProviderConnected] = useState<
    Readonly<Record<SubProviderId, boolean>>
  >(INITIAL_PROVIDER_CONNECTED);
  const [fastMode, setFastMode] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>("exodus");
  return {
    catalog,
    favoriteSlugs,
    hiddenSlugs,
    providerConnected,
    fastMode,
    activeProjectId,
    onFastModeChange: setFastMode,
    onActiveProjectChange: setActiveProjectId,
    onToggleFavorite: (slug) =>
      setFavoriteSlugs((prev) =>
        prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
      ),
    onToggleHidden: (slug, visible) =>
      setHiddenSlugs((prev) =>
        visible
          ? prev.filter((item) => item !== slug)
          : prev.includes(slug)
            ? prev
            : [...prev, slug],
      ),
    onAddCustomModel: (providerId, rawSlug) => {
      const entry = createCustomModelEntry(providerId, rawSlug);
      if (!entry) return;
      setCatalog((prev) =>
        prev.some((item) => item.slug === entry.slug) ? prev : [...prev, entry],
      );
      setHiddenSlugs((prev) => prev.filter((item) => item !== entry.slug));
    },
    onToggleProviderConnection: (providerId) =>
      setProviderConnected((prev) => ({ ...prev, [providerId]: !prev[providerId] })),
  };
}
