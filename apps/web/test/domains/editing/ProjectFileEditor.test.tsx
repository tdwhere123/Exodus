import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { ProjectFileEditor } from "~/domains/editing/ProjectFileEditor";

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({ default: vi.fn() }));

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

it.each([
  { projectId: null, relativePath: "README.md" },
  { projectId: ProjectId.make("project"), relativePath: "/external/README.md" },
  { projectId: ProjectId.make("project"), relativePath: "cover.pdf" },
])("renders an unsupported state for $relativePath in $projectId", (selection) => {
  const io = { readFile: vi.fn(), writeFile: vi.fn() };
  const html = renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ProjectFileEditor
        environmentId={EnvironmentId.make("editor")}
        cwd="/project"
        {...selection}
        io={io}
      />
    </GTProvider>,
  );
  expect(html).toContain("This file cannot be edited");
  expect(html).not.toContain("<textarea");
  expect(io.readFile).not.toHaveBeenCalled();
  expect(io.writeFile).not.toHaveBeenCalled();
});
