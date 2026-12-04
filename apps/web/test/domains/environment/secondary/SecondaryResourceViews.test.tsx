import { ProjectId } from "@exodus/contracts/protocol/identity";
import { DeviceHostId, DeviceId, IssueTrackerKind } from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import DeviceResourceView from "~/domains/environment/secondary/DeviceResourceView";
import IssueResourceView from "~/domains/environment/secondary/IssueResourceView";
import PullRequestResourceView from "~/domains/environment/secondary/PullRequestResourceView";
import WorkflowResourceView from "~/domains/environment/secondary/WorkflowResourceView";

initializeGT({ defaultLocale: "en", locales: ["en"] });

describe("Secondary optional resource views", () => {
  it("renders PR, Issue, Workflow, and Device resource views without mutating active target", () => {
    const before = defaultInteractionTargetStore.getActiveTarget();

    const prMarkup = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <PullRequestResourceView
          resource={{
            kind: "pr",
            projectId: ProjectId.make("proj-1"),
            repository: "exodus/app",
            number: 42,
          }}
          container="resources"
          visible
        />
      </GTProvider>,
    );
    expect(prMarkup).toContain("exodus/app");
    expect(prMarkup).toContain("#42");

    const issueMarkup = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <IssueResourceView
          resource={{
            kind: "issue",
            projectId: ProjectId.make("proj-1"),
            tracker: IssueTrackerKind.make("github"),
            scope: "exodus/app",
            key: "EX-108",
          }}
          container="resources"
          visible
        />
      </GTProvider>,
    );
    expect(issueMarkup).toContain("EX-108");
    expect(issueMarkup).toContain("github");

    const workflowMarkup = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <WorkflowResourceView
          resource={{ kind: "workflow", runId: "run-99", workflow: "nightly-audit" }}
          container="resources"
          visible
        />
      </GTProvider>,
    );
    expect(workflowMarkup).toContain("nightly-audit");
    expect(workflowMarkup).toContain("Connect to an environment to view workflows.");

    const deviceMarkup = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <DeviceResourceView
          resource={{
            kind: "device",
            hostId: DeviceHostId.make("host-local"),
            deviceId: DeviceId.make("ios-sim-1"),
          }}
          container="resources"
          visible
        />
      </GTProvider>,
    );
    expect(deviceMarkup).toContain("ios-sim-1");
    expect(deviceMarkup).toContain("host-local");
    expect(defaultInteractionTargetStore.getActiveTarget()).toEqual(before);
  });
});
