import { QueryClient } from "@tanstack/react-query";

/**
 * SINGLE server-data cache (§18.8): TanStack Query holds snapshot +
 * incremental projection only. UI selection/drafts/expand live in uiStore.
 * No parallel Context business store. No competing cache truths.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});
