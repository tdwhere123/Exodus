import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { ConnectedBotSkillsSection } from "~/domains/settings/connected/ConnectedBotSkillsSection";
import { mapConfigurableWorkspaceViews } from "~/domains/settings/connected/settingsProjection";
import type { ViewCapabilityToggle } from "~/domains/settings/settingsTypes";
import { BundledCapabilities } from "~/domains/settings/view-catalog/BundledCapabilities";
import { ExternalMcpHost } from "~/domains/work/automation/sources/ExternalMcpSettings";
import { useEnvironmentScope } from "~/environments/access";
import { useEnvironmentPresentation, useEnvironmentProviders } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { type SpaceStore } from "~/space/spaceStore";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { ArrowBendUpLeft } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { WorkspaceSurfaceFocusBoundary } from "~/ui/overlays/WorkspaceSurfaceFocusBoundary";
import { Button } from "~/ui/primitives/button";
import "./workspaceCapabilities.css";

const INITIAL_FOCUS = ["[data-capabilities-heading]"];
const RETURN_FOCUS = ['[data-testid="shell-cluster-capabilities"]', "[data-ex-navigation-toggle]"];

type Scope = "connected" | "discover";

interface WorkspaceCapabilitiesProps {
  readonly environmentId: EnvironmentId | null;
  readonly store: SpaceStore;
  readonly onClose: () => void;
  readonly onManageViews: () => void;
  readonly onManageSkills: (botId: BotId) => void;
}

export function WorkspaceCapabilitiesOverlay(props: WorkspaceCapabilitiesProps) {
  const gt = useGT();
  return (
    <WorkspaceSurfaceFocusBoundary
      label={gt("Capabilities")}
      initialFocusSelectors={INITIAL_FOCUS}
      returnFocusSelectors={RETURN_FOCUS}
      onClose={props.onClose}
    >
      <CapabilitiesContents key={props.environmentId ?? "unbound"} {...props} />
    </WorkspaceSurfaceFocusBoundary>
  );
}

function ViewList({ views }: { readonly views: ReadonlyArray<ViewCapabilityToggle> }) {
  const gt = useGT();
  return views.map((view) => (
    <FormRow
      key={view.id}
      label={view.name}
      description={view.description}
      control={
        <span data-capabilities-scope-note="">
          {view.enabled ? gt("Enabled in all spaces") : gt("Disabled in all spaces")}
        </span>
      }
    />
  ));
}

function CapabilitiesContents({
  environmentId,
  store,
  onClose,
  onManageViews,
  onManageSkills,
}: WorkspaceCapabilitiesProps) {
  const gt = useGT();
  const translate = useMessages();
  const [scope, setScope] = useState<Scope>("connected");
  const { presentation } = useEnvironmentPresentation(environmentId);
  const liveEnvironment = presentation?.connection.phase === "connected" ? environmentId : null;
  const config = liveEnvironment !== null ? presentation?.serverConfig : null;
  const providers = useEnvironmentProviders();
  const canReadOrchestration = useEnvironmentScope(liveEnvironment, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(liveEnvironment, AuthOrchestrationOperateScope);
  const canWriteSettings = useEnvironmentScope(liveEnvironment, AuthSettingsWriteScope);
  const domain = useExodusDomainProjection(canReadOrchestration ? liveEnvironment : null);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  // Registry availability and persisted Space state share a subscription.
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const views = mapConfigurableWorkspaceViews(store.registry, translate);
  const enabled = views.filter((view) => view.enabled);
  const disabled = views.filter((view) => !view.enabled);
  const connected = gt("Connected capabilities");
  const discover = gt("Discover");
  const hostBundle =
    config?.bundledApps === undefined
      ? undefined
      : {
          label: config.environment.label,
          version: config.environment.serverVersion,
          apps: config.bundledApps,
        };
  const writer =
    liveEnvironment && canWriteSettings && canOperate && canReadOrchestration
      ? { environmentId: liveEnvironment, dispatchCommand }
      : undefined;

  return (
    <div data-slot="workspace-capabilities" data-testid="workspace-capabilities">
      <div data-capabilities-page="">
        <header data-capabilities-header="">
          <div>
            <h1 data-capabilities-heading="" tabIndex={-1}>
              {gt("Capabilities")}
            </h1>
            <p>
              <T>Manage workspace views, skills and tool connections in one place.</T>
            </p>
            {config && <p data-capabilities-host="">{config.environment.label}</p>}
          </div>
          <Button size="sm" variant="ghost-muted" onClick={onClose}>
            <ArrowBendUpLeft size={15} aria-hidden="true" />
            {gt("Back to workspace")}
          </Button>
        </header>
        <SegmentedControl
          variant="track"
          ariaLabel={gt("Capability directory")}
          items={[
            { id: "connected", label: connected },
            { id: "discover", label: discover },
          ]}
          value={scope}
          onValueChange={setScope}
        />
        <section
          hidden={scope !== "connected"}
          role="tabpanel"
          aria-label={connected}
          data-capabilities-content=""
        >
          {liveEnvironment === null || !config ? (
            <FormSection title={gt("Host connections")}>
              <p role="status">
                {liveEnvironment === null ? (
                  <T>Connect a host to manage its skills and MCP services.</T>
                ) : (
                  <T>Waiting for host capability information…</T>
                )}
              </p>
            </FormSection>
          ) : (
            <>
              {canReadOrchestration ? (
                <ConnectedBotSkillsSection
                  state={domain.status === "ready" ? domain.state : null}
                  providers={providers.get(liveEnvironment) ?? []}
                  supported={config.managedSkillsSupported}
                  writer={writer}
                  onManage={onManageSkills}
                />
              ) : (
                <FormSection title={gt("Skills")}>
                  <p>
                    <T>Reading skills requires workspace read access.</T>
                  </p>
                </FormSection>
              )}
              {canWriteSettings ? (
                <ExternalMcpHost key={liveEnvironment} environmentId={liveEnvironment} />
              ) : (
                <FormSection title={gt("External MCP services")}>
                  <p>
                    <T>Managing MCP services requires host settings access.</T>
                  </p>
                </FormSection>
              )}
            </>
          )}
          <FormSection
            title={gt("Views in all spaces")}
            action={
              <Button size="xs" variant="ghost-muted" onClick={onManageViews}>
                <T>Manage views</T>
              </Button>
            }
          >
            {enabled.length ? (
              <ViewList views={enabled} />
            ) : (
              <p>{views.length ? <T>No views enabled</T> : <T>No configurable views</T>}</p>
            )}
          </FormSection>
          {hostBundle && <BundledCapabilities bundle={hostBundle} />}
        </section>
        <section
          hidden={scope !== "discover"}
          role="tabpanel"
          aria-label={discover}
          data-capabilities-content=""
        >
          <FormSection
            title={gt("Optional workspace views")}
            description={gt(
              "Browse views provided by Exodus. Some require a project, device or host capability.",
            )}
            action={
              <Button size="xs" variant="ghost-muted" onClick={onManageViews}>
                <T>Manage views</T>
              </Button>
            }
          >
            {disabled.length ? (
              <ViewList views={disabled} />
            ) : (
              <p>{views.length ? <T>All views are enabled</T> : <T>No configurable views</T>}</p>
            )}
          </FormSection>
        </section>
      </div>
    </div>
  );
}
