import type { PreviewResourceRef } from "@exodus/contracts/protocol/resource-ref";
import {
  FILL_PREVIEW_VIEWPORT,
  type DiscoveredLocalServer,
  type PreviewAppearancePreference,
  type PreviewViewportSetting,
} from "@exodus/contracts/workspace";
import { PREVIEW_VIEWPORT_PRESETS } from "@exodus/shared/previewViewport";
import { T, useGT } from "gt-react";
import { useState, type FormEvent } from "react";
import { PreviewContainerView, type PreviewViewAdapter } from "./PreviewContainerView";
import { viewportPillLabel } from "./previewSessionAdapter";
import {
  ArrowClockwise,
  ArrowSquareOut,
  CaretDown,
  CaretLeft,
  CaretRight,
  CursorClick,
  Check,
  DeviceMobile,
  Globe,
  Laptop,
  Lightning,
  Monitor,
  Palette,
  WarningCircle,
  X,
} from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { Spinner } from "~/ui/layout/spinner";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import "./preview-view.css";

export type PreviewWorkspaceStatus =
  | "loading"
  | "live"
  | "idle"
  | "disconnected"
  | "unavailable"
  | "error";

export interface ConnectedPreviewWorkspaceProps {
  readonly resource: PreviewResourceRef;
  readonly visible: boolean;
  readonly status: PreviewWorkspaceStatus;
  readonly adapter: PreviewViewAdapter | null;
  readonly url?: string | null;
  readonly pageTitle?: string | null;
  readonly viewport?: PreviewViewportSetting | null;
  readonly colorScheme?: PreviewAppearancePreference | null;
  readonly canGoBack?: boolean;
  readonly canGoForward?: boolean;
  readonly isNavigating?: boolean;
  readonly isOpening?: boolean;
  readonly errorMessage?: string | null;
  readonly actionError?: string | null;
  readonly discoveredServers?: ReadonlyArray<DiscoveredLocalServer>;
  readonly onStopDiscoveredServer?: ((server: DiscoveredLocalServer) => void) | undefined;
  readonly browserProfiles?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly onClearBrowserProfile?: ((profileId: string) => void) | undefined;
  readonly canOpenExternal?: boolean;
  readonly onNavigate?: (url: string) => void;
  readonly onBack?: () => void;
  readonly onForward?: () => void;
  readonly onReload?: () => void;
  readonly onStopLoading?: () => void;
  readonly onSelectViewport?: (viewport: PreviewViewportSetting) => void;
  readonly onSelectColorScheme?: (colorScheme: PreviewAppearancePreference) => void;
  readonly onCloseSession?: () => void;
  readonly onDismissActionError?: () => void;
  readonly elementPicker?: {
    readonly active: boolean;
    readonly enabled: boolean;
    readonly toggle: () => void;
  };
  readonly onOpenExternal?: () => void;
  readonly onRetry?: () => void;
  readonly className?: string;
}

const FEATURED_VIEWPORT_PRESET_IDS = [
  "iphone-14-pro-max",
  "iphone-se",
  "pixel-7",
  "ipad-mini",
  "ipad-air",
] as const;

export const DEFAULT_PREVIEW_APPEARANCE: PreviewAppearancePreference = "system";

const DESKTOP_FREEFORM_VIEWPORT: PreviewViewportSetting = {
  _tag: "freeform",
  width: 1280,
  height: 800,
};

function viewportEquals(
  left: PreviewViewportSetting | null | undefined,
  right: PreviewViewportSetting,
): boolean {
  if (!left) return right._tag === "fill";
  if (left._tag !== right._tag) return false;
  if (left._tag === "fill" && right._tag === "fill") return true;
  if (left._tag === "freeform" && right._tag === "freeform") {
    return left.width === right.width && left.height === right.height;
  }
  if (left._tag === "preset" && right._tag === "preset") {
    return left.presetId === right.presetId;
  }
  return false;
}

function ViewportMenu({
  viewport,
  viewportLabel,
  onSelectViewport,
}: {
  readonly viewport: PreviewViewportSetting | null | undefined;
  readonly viewportLabel: string | null;
  readonly onSelectViewport?: ((viewport: PreviewViewportSetting) => void) | undefined;
}) {
  const gt = useGT();
  const displayLabel = viewportLabel ?? gt("Responsive");
  const featuredPresets = PREVIEW_VIEWPORT_PRESETS.filter((preset) =>
    (FEATURED_VIEWPORT_PRESET_IDS as readonly string[]).includes(preset.id),
  );

  if (!onSelectViewport) {
    return viewportLabel ? (
      <Badge variant="secondary" size="sm" data-slot="preview-viewport-pill">
        {viewportLabel}
      </Badge>
    ) : null;
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-slot="preview-viewport-pill"
            aria-label={gt("Preview viewport: {label}", { label: displayLabel })}
          />
        }
      >
        {viewport?._tag === "preset" ? (
          <DeviceMobile size={12} aria-hidden="true" />
        ) : viewport?._tag === "freeform" ? (
          <Laptop size={12} aria-hidden="true" />
        ) : (
          <Monitor size={12} aria-hidden="true" />
        )}
        <span data-slot="preview-viewport-label">{displayLabel}</span>
        <CaretDown size={10} aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4}>
        <MenuItem onClick={() => onSelectViewport(FILL_PREVIEW_VIEWPORT)}>
          <Monitor size={13} aria-hidden="true" />
          <span className="flex-1">
            <T>Responsive</T>
          </span>
          {viewportEquals(viewport, FILL_PREVIEW_VIEWPORT) ? (
            <Check size={13} aria-hidden="true" />
          ) : null}
        </MenuItem>
        <MenuItem onClick={() => onSelectViewport(DESKTOP_FREEFORM_VIEWPORT)}>
          <Laptop size={13} aria-hidden="true" />
          <span className="flex-1">
            <T>Desktop</T> (1280 × 800)
          </span>
          {viewportEquals(viewport, DESKTOP_FREEFORM_VIEWPORT) ? (
            <Check size={13} aria-hidden="true" />
          ) : null}
        </MenuItem>
        <MenuSeparator />
        {featuredPresets.map((preset) => {
          const setting: PreviewViewportSetting = {
            _tag: "preset",
            presetId: preset.id,
            width: preset.width,
            height: preset.height,
          };
          return (
            <MenuItem key={preset.id} onClick={() => onSelectViewport(setting)}>
              <DeviceMobile size={13} aria-hidden="true" />
              <span className="flex-1">
                {preset.label} · {preset.detail}
              </span>
              {viewportEquals(viewport, setting) ? <Check size={13} aria-hidden="true" /> : null}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

function AppearanceMenu({
  colorScheme,
  onSelectColorScheme,
}: {
  readonly colorScheme: PreviewAppearancePreference;
  readonly onSelectColorScheme: (colorScheme: PreviewAppearancePreference) => void;
}) {
  const gt = useGT();
  const options: ReadonlyArray<{
    readonly value: PreviewAppearancePreference;
    readonly label: string;
  }> = [
    { value: "system", label: gt("System appearance") },
    { value: "light", label: gt("Light appearance") },
    { value: "dark", label: gt("Dark appearance") },
  ];

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="ghost-muted" size="icon-xs" aria-label={gt("Preview appearance")} />
        }
      >
        <Palette size={14} aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4}>
        {options.map((option) => (
          <MenuItem key={option.value} onClick={() => onSelectColorScheme(option.value)}>
            <span className="flex-1">{option.label}</span>
            {colorScheme === option.value ? <Check size={13} aria-hidden="true" /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function PreviewLauncher({
  urlInput,
  onUrlInputChange,
  onSubmitUrl,
  isOpening,
  discoveredServers,
  onStopDiscoveredServer,
  browserProfiles,
  onClearBrowserProfile,
}: {
  readonly urlInput: string;
  readonly onUrlInputChange: (next: string) => void;
  readonly onSubmitUrl: (url: string) => void;
  readonly isOpening: boolean;
  readonly discoveredServers: ReadonlyArray<DiscoveredLocalServer>;
  readonly onStopDiscoveredServer?: ((server: DiscoveredLocalServer) => void) | undefined;
  readonly browserProfiles?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly onClearBrowserProfile?: ((profileId: string) => void) | undefined;
}) {
  const gt = useGT();

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = urlInput.trim();
    if (trimmed.length > 0) onSubmitUrl(trimmed);
  };

  return (
    <div data-slot="preview-centered-state">
      <div data-slot="preview-launcher">
        <div data-slot="preview-launcher-header">
          <span data-slot="preview-launcher-icon" aria-hidden="true">
            <Globe size={22} weight="light" />
          </span>
          <h2 data-slot="preview-launcher-title">
            <T>Open browser preview</T>
          </h2>
          <p data-slot="preview-launcher-desc">
            <T>Enter any URL or launch a detected local dev server.</T>
          </p>
        </div>

        <form data-slot="preview-launcher-form" onSubmit={handleSubmit}>
          <Input
            size="sm"
            value={urlInput}
            onChange={(event) => onUrlInputChange(event.currentTarget.value)}
            placeholder={gt("localhost:3000 or https://example.com")}
            aria-label={gt("Preview launch URL")}
            disabled={isOpening}
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={isOpening || urlInput.trim().length === 0}
          >
            {isOpening ? <Spinner size="xs" aria-hidden="true" /> : null}
            <T>Open</T>
          </Button>
        </form>

        {discoveredServers.length > 0 ? (
          <div data-slot="preview-discovered-servers">
            <p data-slot="preview-discovered-heading">
              <T>Detected local servers</T>
            </p>
            <div data-slot="preview-discovered-list">
              {discoveredServers.map((server) => (
                <span
                  key={`${server.host}:${server.port}:${server.url}`}
                  data-slot="preview-server-chip"
                >
                  <button
                    type="button"
                    disabled={isOpening}
                    onClick={() => onSubmitUrl(server.url)}
                  >
                    <Lightning size={12} aria-hidden="true" />
                    <span data-slot="preview-server-url">{server.url}</span>
                    {server.processName ? (
                      <span data-slot="preview-server-proc">{server.processName}</span>
                    ) : null}
                  </button>
                  {server.pid !== null && onStopDiscoveredServer ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label={gt("Stop {url}", { url: server.url })}
                      onClick={() => onStopDiscoveredServer(server)}
                    >
                      <T>Stop</T>
                    </Button>
                  ) : null}
                </span>
              ))}
            </div>
          </div>
        ) : null}
        {(browserProfiles?.length ?? 0) > 0 && onClearBrowserProfile ? (
          <div data-slot="preview-browser-profiles">
            <p>
              <T>Browser profiles</T>
            </p>
            <div data-slot="preview-browser-profiles-list">
              {browserProfiles?.map((profile) => (
                <Button
                  key={profile.id}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => onClearBrowserProfile(profile.id)}
                >
                  {gt("Clear {name}", { name: profile.name })}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Presentation wrapper around `PreviewContainerView` with interactive browser toolbar and explicit states.
 */
export function ConnectedPreviewWorkspace(props: ConnectedPreviewWorkspaceProps) {
  const gt = useGT();
  const syncedUrl = props.url ?? "";
  const [addressDraft, setAddressDraft] = useState<{
    readonly synced: string;
    readonly value: string;
  }>({ synced: syncedUrl, value: syncedUrl });
  const inputValue = addressDraft.synced === syncedUrl ? addressDraft.value : syncedUrl;

  const targetLabel = props.url ?? props.pageTitle ?? props.resource.sessionId;
  const viewportLabel = viewportPillLabel(props.viewport, gt);
  const canReload =
    Boolean(props.onReload) &&
    props.status !== "disconnected" &&
    props.status !== "unavailable" &&
    props.status !== "idle";
  const canStop = Boolean(props.isNavigating && props.onStopLoading && props.status === "live");
  const canOpenExternal =
    Boolean(props.onOpenExternal) && (props.canOpenExternal ?? Boolean(props.url));
  const canEditAddress = Boolean(props.onNavigate) && props.status !== "unavailable";
  const colorScheme = props.colorScheme ?? DEFAULT_PREVIEW_APPEARANCE;

  const handleAddressSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed || !props.onNavigate) return;
    props.onNavigate(trimmed);
  };

  return (
    <TooltipProvider delay={180}>
      <section
        aria-label={gt("Preview workspace: {target}", { target: targetLabel })}
        data-slot="preview-resource-view"
        data-status={props.status}
        data-visible={props.visible ? "true" : "false"}
        className={props.className}
      >
        <header data-slot="preview-toolbar">
          <div data-slot="preview-toolbar-nav">
            {props.onBack ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      disabled={!props.canGoBack || props.status !== "live"}
                      onClick={props.onBack}
                      aria-label={gt("Go back")}
                    />
                  }
                >
                  <CaretLeft />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Back</T>
                </TooltipPopup>
              </Tooltip>
            ) : null}

            {props.onForward ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      disabled={!props.canGoForward || props.status !== "live"}
                      onClick={props.onForward}
                      aria-label={gt("Go forward")}
                    />
                  }
                >
                  <CaretRight />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Forward</T>
                </TooltipPopup>
              </Tooltip>
            ) : null}

            {canStop ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      onClick={props.onStopLoading}
                      aria-label={gt("Stop loading")}
                    />
                  }
                >
                  <X />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Stop loading</T>
                </TooltipPopup>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      disabled={!canReload}
                      onClick={props.onReload}
                      aria-label={gt("Reload preview")}
                    />
                  }
                >
                  <ArrowClockwise />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Reload preview</T>
                </TooltipPopup>
              </Tooltip>
            )}
          </div>

          <form data-slot="preview-toolbar-target" onSubmit={handleAddressSubmit}>
            {props.status === "loading" || props.isNavigating || props.isOpening ? (
              <Spinner size="xs" tone="muted" />
            ) : (
              <Globe data-slot="preview-toolbar-icon" size={14} aria-hidden="true" />
            )}
            {canEditAddress ? (
              <input
                type="text"
                data-slot="preview-toolbar-url"
                aria-label={gt("Preview address")}
                placeholder={gt("Enter URL or localhost:3000")}
                value={inputValue}
                onChange={(event) =>
                  setAddressDraft({ synced: syncedUrl, value: event.currentTarget.value })
                }
              />
            ) : (
              <span data-slot="preview-toolbar-url" aria-label={gt("Preview address")}>
                {targetLabel}
              </span>
            )}
          </form>

          <div data-slot="preview-toolbar-meta">
            <ViewportMenu
              viewport={props.viewport}
              viewportLabel={viewportLabel}
              onSelectViewport={props.onSelectViewport}
            />
          </div>

          <div data-slot="preview-toolbar-actions">
            {props.elementPicker && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant={props.elementPicker.active ? "default" : "ghost-muted"}
                      size="icon-xs"
                      aria-label={gt("Select element or region")}
                      aria-pressed={props.elementPicker.active}
                      disabled={!props.elementPicker.enabled}
                      onClick={props.elementPicker.toggle}
                    />
                  }
                >
                  <CursorClick weight={props.elementPicker.active ? "fill" : "regular"} />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Select element or region</T>
                </TooltipPopup>
              </Tooltip>
            )}
            {props.onSelectColorScheme ? (
              <AppearanceMenu
                colorScheme={colorScheme}
                onSelectColorScheme={props.onSelectColorScheme}
              />
            ) : null}

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    disabled={!canOpenExternal}
                    onClick={props.onOpenExternal}
                    aria-label={gt("Open external link")}
                  />
                }
              >
                <ArrowSquareOut />
              </TooltipTrigger>
              <TooltipPopup>
                <T>Open external link</T>
              </TooltipPopup>
            </Tooltip>

            {props.onCloseSession && props.status === "live" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      onClick={props.onCloseSession}
                      aria-label={gt("Close preview session")}
                    />
                  }
                >
                  <X />
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Close session</T>
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </header>

        {props.actionError ? (
          <div data-slot="preview-action-error" role="alert">
            <span data-slot="preview-action-error-content">
              <WarningCircle size={14} aria-hidden="true" />
              <span>{props.actionError}</span>
            </span>
            {props.onDismissActionError ? (
              <Button
                variant="ghost-muted"
                size="icon-xs"
                onClick={props.onDismissActionError}
                aria-label={gt("Dismiss preview error")}
              >
                <X size={12} />
              </Button>
            ) : null}
          </div>
        ) : null}

        <div data-slot="preview-stage">
          {props.status === "loading" && !props.adapter ? (
            <div data-slot="preview-centered-state">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Spinner size="md" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Loading preview</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Opening preview…</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : props.status === "idle" ? (
            <PreviewLauncher
              urlInput={inputValue}
              onUrlInputChange={(next) => setAddressDraft({ synced: syncedUrl, value: next })}
              onSubmitUrl={(url) => props.onNavigate?.(url)}
              isOpening={Boolean(props.isOpening)}
              discoveredServers={props.discoveredServers ?? []}
              {...(props.onStopDiscoveredServer
                ? { onStopDiscoveredServer: props.onStopDiscoveredServer }
                : {})}
              {...(props.browserProfiles ? { browserProfiles: props.browserProfiles } : {})}
              {...(props.onClearBrowserProfile
                ? { onClearBrowserProfile: props.onClearBrowserProfile }
                : {})}
            />
          ) : props.status === "error" ? (
            <div data-slot="preview-centered-state" role="alert">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <WarningCircle />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Preview failed to load</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    {props.errorMessage ?? gt("Could not load this preview.")}
                  </EmptyDescription>
                </EmptyHeader>
                {props.onRetry && (
                  <Button variant="secondary" size="sm" onClick={props.onRetry}>
                    <ArrowClockwise />
                    <T>Retry</T>
                  </Button>
                )}
              </Empty>
            </div>
          ) : props.status === "disconnected" ||
            props.status === "unavailable" ||
            !props.adapter ? (
            <div data-slot="preview-centered-state">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Globe />
                  </EmptyMedia>
                  <EmptyTitle>
                    {props.status === "disconnected" ? (
                      <T>Preview disconnected</T>
                    ) : (
                      <T>Preview unavailable</T>
                    )}
                  </EmptyTitle>
                  <EmptyDescription>
                    {props.errorMessage ??
                      (props.status === "disconnected"
                        ? gt("This preview session has disconnected.")
                        : gt("No browser preview is active."))}
                  </EmptyDescription>
                </EmptyHeader>
                {props.onRetry && (
                  <Button variant="secondary" size="sm" onClick={props.onRetry}>
                    <ArrowClockwise />
                    <T>Retry</T>
                  </Button>
                )}
              </Empty>
            </div>
          ) : (
            <div data-slot="preview-surface-host">
              <PreviewContainerView
                resource={props.resource}
                adapter={props.adapter}
                visible={props.visible}
              />
            </div>
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}
