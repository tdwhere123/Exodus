// @effect-diagnostics nodeBuiltinImport:off - reads the veil stylesheet from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { DraftProposal } from "@exodus/contracts/workspace";
import { describe, expect, it } from "vite-plus/test";

import { selectDraftForFile } from "~/domains/files/writer-status/DraftProposalReview";

const projectId = ProjectId.make("project-1");

function proposal(
  patch: Partial<DraftProposal> & Pick<DraftProposal, "proposalId" | "status" | "updatedAt">,
): DraftProposal {
  return {
    resource: { kind: "workspace_file", projectId, relativePath: "src/notes.md", cwd: "/repo" },
    baseDigest: "a".repeat(64),
    authorKind: "bot",
    authorLabel: "Ada",
    createdAt: patch.updatedAt,
    ...patch,
  };
}

describe("draft proposal selection", () => {
  it("prefers the newest pending draft for the selected file", () => {
    const older = proposal({
      proposalId: "older",
      status: "pending",
      updatedAt: "2026-08-01T00:00:00.000Z",
    });
    const newer = proposal({
      proposalId: "newer",
      status: "pending",
      updatedAt: "2026-08-02T00:00:00.000Z",
      content: "next",
    });
    const otherFile = proposal({
      proposalId: "other",
      status: "pending",
      updatedAt: "2026-08-03T00:00:00.000Z",
      resource: { kind: "workspace_file", projectId, relativePath: "src/other.md", cwd: "/repo" },
    });
    expect(
      selectDraftForFile([older, otherFile, newer], projectId, "./src/notes.md")?.proposalId,
    ).toBe("newer");
    expect(selectDraftForFile(null, projectId, "src/notes.md")).toBeNull();
  });

  it("keeps a stale draft visible when nothing pending remains", () => {
    const stale = proposal({
      proposalId: "stale",
      status: "stale",
      updatedAt: "2026-08-04T00:00:00.000Z",
    });
    expect(selectDraftForFile([stale], projectId, "src/notes.md")?.status).toBe("stale");
  });
});

describe("writer veil motion", () => {
  it("disables the veil animation for reduced motion", () => {
    const css = NodeFS.readFileSync(
      NodePath.resolve(
        NodePath.dirname(new URL(import.meta.url).pathname),
        "../../../../src/domains/files/writer-status/writer-status.css",
      ),
      "utf8",
    );
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain('[data-ex-reduced-motion="true"] [data-slot="writer-beacon"]');
    expect(css).toContain("animation: none");
  });
});
