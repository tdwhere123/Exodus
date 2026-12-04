import { T, useGT } from "gt-react";

import type { ViewProps } from "~/space/viewRegistry";
import { FlowArrow } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import "./secondary-views.css";

export default function WorkflowResourceView({ resource, visible }: ViewProps<"workflow">) {
  const gt = useGT();
  const label = resource.workflow ?? resource.runId;

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="workflow"
      data-visible={visible ? "true" : "false"}
      aria-label={gt("Workflow {label}", { label })}
    >
      <header data-slot="secondary-resource-header">
        <div data-slot="secondary-resource-heading">
          <FlowArrow size={15} aria-hidden="true" />
          <span data-slot="secondary-resource-title">{label}</span>
          <Badge variant="secondary">
            <T>In development</T>
          </Badge>
        </div>
      </header>
      <div data-slot="secondary-resource-body">
        <div data-slot="secondary-resource-card">
          <p data-slot="secondary-resource-notice">
            <T>
              Workflow is currently driven by agent and automation orchestration. Dedicated
              user-facing run inspection is in development.
            </T>
          </p>
          <dl data-slot="secondary-resource-meta-grid">
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Run ID</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{resource.runId}</dd>
            </div>
            {resource.workflow ? (
              <div data-slot="secondary-resource-meta-item">
                <dt data-slot="secondary-resource-meta-label">
                  <T>Workflow</T>
                </dt>
                <dd data-slot="secondary-resource-meta-value">{resource.workflow}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>
    </section>
  );
}
