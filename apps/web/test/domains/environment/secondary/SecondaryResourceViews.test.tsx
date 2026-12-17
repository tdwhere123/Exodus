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
import { createViewRef } from "~/space/spaceLayout";
import { makeIssueBrowserResource, makePullRequestBrowserResource } from "~/space/viewRegistry";

initializeGT({ defaultLocale: "en", locales: ["en"] });

describe("Secondary optional resource views", () => {
  it("keeps the PR and Issue filters but omits the switcher only for matching project tabs", () => {
    const project = ProjectId.make("project");
    const pr = makePullRequestBrowserResource(project);
    const issue = makeIssueBrowserResource(project);
    for (const other of [project, ProjectId.make("another")]) {
      const markup = renderToStaticMarkup(
        <GTProvider locale="en" translations={{ en: {} }}>
          <PullRequestResourceView
            resource={pr}
            container="resources"
            visible
            tabs={[createViewRef(pr), createViewRef(makeIssueBrowserResource(other))]}
          />
          <IssueResourceView
            resource={issue}
            container="resources"
            visible
            tabs={[createViewRef(issue), createViewRef(makePullRequestBrowserResource(other))]}
          />
        </GTProvider>,
      );
      expect(markup.match(/aria-label="Source control views"/g) ?? []).toHaveLength(
        other === project ? 0 : 2,
      );
      expect(markup).toContain("Search issues");
      expect(markup).toContain("Search pull requests");
    }
  });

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
