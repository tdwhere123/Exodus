import { msg, T, useGT, Var } from "gt-react";
import { useState } from "react";

import { APP_DISPLAY_NAME } from "../host/branding";
import { Info, SlidersHorizontal, WarningCircle } from "../ui/icons";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/layout/alert";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/layout/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/layout/empty";
import { MiddleTruncate } from "../ui/layout/middle-truncate";
import { ScrollArea } from "../ui/layout/scroll-area";
import { Separator } from "../ui/layout/separator";
import { Skeleton } from "../ui/layout/skeleton";
import { Spinner } from "../ui/layout/spinner";
import { StandalonePageHeader } from "../ui/layout/standalone-page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/layout/table";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "../ui/layout/tabs";
import { ToastProvider, toastManager } from "../ui/layout/toast";
import { FindBar } from "../ui/overlays/FindBar";
import { Badge } from "../ui/primitives/badge";
import { Button } from "../ui/primitives/button";
import { Input } from "../ui/primitives/input";
import { AnimatedHeight } from "../ui/surfaces/AnimatedHeight";
import { AnimatedWidth } from "../ui/surfaces/AnimatedWidth";
import { ComposerBanner } from "../ui/surfaces/ComposerBanner";
import { ComposerSurface } from "../ui/surfaces/ComposerSurface";
import { RefreshIcon } from "../ui/surfaces/RefreshIcon";
import type { ExodusThemeId } from "../ui/theme";
import type {
  ExhibitState,
  GalleryExhibit,
  GalleryLocale,
  GalleryViewport,
} from "./galleryRegistry";
import { UiOverlaysSection, UiPrimitivesSection } from "./UiCrateSections";

interface UiCrateContext {
  readonly state: ExhibitState;
  readonly theme: ExodusThemeId;
  readonly locale: GalleryLocale;
  readonly viewport: GalleryViewport;
}

function UiLayoutAndSurfacesSection() {
  const gt = useGT();
  const [bannerOpen, setBannerOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [chipCount, setChipCount] = useState(2);

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-4 rounded-xl border border-(--ex-border) bg-(--ex-surface) p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-(color:--ex-text)">
            <T>Layout & Feedback</T>
          </h3>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              toastManager.add({
                type: "info",
                title: gt("Queued toast preview"),
                description: gt("Delivered through ToastProvider using semantic tokens."),
              })
            }
          >
            <T>Trigger toast</T>
          </Button>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Tabs defaultValue="tabs-info">
            <TabsList variant="underline">
              <TabsTab value="tabs-info">
                <T>Summary</T>
              </TabsTab>
              <TabsTab value="tabs-table">
                <T>Records</T>
              </TabsTab>
              <TabsTab value="tabs-truncate">
                <T>Paths</T>
              </TabsTab>
              <TabsIndicator />
            </TabsList>

            <TabsPanel value="tabs-info">
              <div className="pt-2">
                <Alert variant="info">
                  <Info aria-hidden />
                  <AlertTitle>
                    <T>Aligned tokens</T>
                  </AlertTitle>
                  <AlertDescription>
                    <T>Tabs, alerts, and scroll regions share unified focus and border tokens.</T>
                  </AlertDescription>
                </Alert>
              </div>
            </TabsPanel>

            <TabsPanel value="tabs-table">
              <div className="pt-2">
                <div className="rounded-lg border border-(--ex-border)">
                  <ScrollArea scrollFade className="h-28">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>
                            <T>Component</T>
                          </TableHead>
                          <TableHead>
                            <T>Status</T>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        <TableRow>
                          <TableCell>
                            <code>Button / Badge</code>
                          </TableCell>
                          <TableCell>
                            <Badge size="sm" variant="success">
                              <T>Ready</T>
                            </Badge>
                          </TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell>FloatingDetailsCard</TableCell>
                          <TableCell>
                            <Badge size="sm" variant="info">
                              280px
                            </Badge>
                          </TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell>ComposerSurface</TableCell>
                          <TableCell>
                            <Badge size="sm" variant="success">
                              <T>Ready</T>
                            </Badge>
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </ScrollArea>
                </div>
              </div>
            </TabsPanel>

            <TabsPanel value="tabs-truncate">
              <div className="pt-2">
                <div className="rounded-lg border border-(--ex-border) p-2.5 text-xs">
                  <MiddleTruncate value="apps/web/src/ui/overlays/FloatingDetailsCard.tsx" />
                </div>
              </div>
            </TabsPanel>
          </Tabs>

          <div className="flex flex-col gap-3 rounded-lg border border-(--ex-border) bg-(--ex-canvas) p-3">
            <StandalonePageHeader
              context={APP_DISPLAY_NAME}
              title={<T>Standalone panel header</T>}
              description={<T>Tokenized card header usable in standalone routes.</T>}
            />
            <Separator />
            <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
              <CollapsibleTrigger render={<Button size="xs" variant="ghost" />}>
                {detailsOpen ? <T>Hide collapsible note</T> : <T>Show collapsible note</T>}
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <p className="pt-2 text-xs text-(color:--ex-text-muted)">
                  <T>Collapsible height animates smoothly without fixed pixel assumptions.</T>
                </p>
              </CollapsiblePanel>
            </Collapsible>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-(--ex-border) bg-(--ex-canvas) p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-(color:--ex-text)">
            <T>Surfaces & Motion</T>
          </h3>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-full border border-(--ex-border) bg-(--ex-surface) px-2.5 py-0.5 text-xs">
              <AnimatedWidth>
                <span>
                  <T>
                    <Var>{chipCount}</Var> active
                  </T>
                </span>
              </AnimatedWidth>
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => setChipCount((c) => (c >= 12 ? 2 : c + 10))}
            >
              <T>Resize chip</T>
            </Button>
            {!bannerOpen ? (
              <Button size="xs" variant="outline" onClick={() => setBannerOpen(true)}>
                <T>Show banner</T>
              </Button>
            ) : null}
          </div>
        </div>

        <ComposerSurface.Shell contextRow>
          {bannerOpen ? (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root variant="info">
                <ComposerBanner.Row>
                  <ComposerBanner.Icon>
                    <RefreshIcon refreshing />
                  </ComposerBanner.Icon>
                  <ComposerBanner.Content>
                    <span className="truncate font-medium">
                      <T>Attached glass banner tucked smoothly into composer lip</T>
                    </span>
                  </ComposerBanner.Content>
                  <ComposerBanner.Actions>
                    <ComposerBanner.Dismiss
                      aria-label={gt("Dismiss preview banner")}
                      onClick={() => setBannerOpen(false)}
                    />
                  </ComposerBanner.Actions>
                </ComposerBanner.Row>
              </ComposerBanner.Root>
            </ComposerBanner.Attachment>
          ) : null}
          <ComposerSurface.Host contextRow>
            <ComposerSurface.Main>
              <AnimatedHeight>
                <div className="px-4 py-3 text-xs text-(color:--ex-text)">
                  <T>Frosted composer host with top hairline specular sheen.</T>
                </div>
              </AnimatedHeight>
            </ComposerSurface.Main>
            <ComposerSurface.ContextStrip>
              <div className="pb-2 text-xs">
                <span>branch: ui-crate</span>
              </div>
            </ComposerSurface.ContextStrip>
          </ComposerSurface.Host>
        </ComposerSurface.Shell>
      </section>
    </div>
  );
}

function UiCrateExhibit({ state, viewport }: UiCrateContext) {
  const gt = useGT();

  if (state === "loading") {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-(--ex-border) bg-(--ex-surface) p-4">
        <div className="flex items-center gap-2">
          <Spinner size="sm" tone="muted" />
          <RefreshIcon refreshing size="sm" />
          <span className="text-xs text-(color:--ex-text-muted)">
            <T>Loading interface showcase...</T>
          </span>
        </div>
        <Skeleton className="h-5 w-48" />
        <Skeleton shape="card" className="h-24 w-full" />
      </div>
    );
  }

  if (state === "empty") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SlidersHorizontal aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            <T>No active widgets pinned</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Primitives and overlay drawers render here once populated.</T>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" variant="outline">
            <T>Restore defaults</T>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  if (state === "error") {
    return (
      <div className="flex flex-col gap-3">
        <Alert variant="error">
          <WarningCircle aria-hidden />
          <AlertTitle>
            <T>Surface verification failed</T>
          </AlertTitle>
          <AlertDescription>
            <T>Simulated error state across alert, invalid input, and find bar.</T>
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="destructive-outline">
              <T>Retry</T>
            </Button>
          </AlertAction>
        </Alert>
        <Input
          aria-invalid="true"
          aria-label={gt("Invalid input example")}
          defaultValue="invalid"
        />
        <FindBar
          open
          query="token"
          matchCount={0}
          activeIndex={0}
          status="error"
          onRetry={() => {}}
          onQueryChange={() => {}}
          onNext={() => {}}
          onPrevious={() => {}}
          onClose={() => {}}
        />
      </div>
    );
  }

  return (
    <ToastProvider position="bottom-right">
      <div className="flex flex-col gap-4">
        <UiPrimitivesSection interactive={state === "interactive"} />
        <UiOverlaysSection viewport={viewport} />
        <UiLayoutAndSurfacesSection />
      </div>
    </ToastProvider>
  );
}

export const UI_CRATE_EXHIBIT: GalleryExhibit = {
  id: "ui-primitives-surfaces",
  title: msg("UI Primitives & Surfaces"),
  domain: msg("Design System"),
  description: msg(
    "Sanitized Base UI primitives, overlays, layout containers, and frosted surfaces across all themes.",
  ),
  render: (ctx) => <UiCrateExhibit {...ctx} />,
};
