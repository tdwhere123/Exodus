import { T, msg, useMessages } from "gt-react";
import { VIEW_PREVIEW_ORDER } from "./ViewCatalogPreview";

const guides = {
  "daily-files": [
    msg("Pick up a recently edited document, browse by companion, or find a favorite."),
    msg("Keep a conversation open beside your notes. You can start a document without a project."),
  ],
  git: [
    msg(
      "Choose a repository. Check the changed files, stage the ones you want and review the commit graph before committing.",
    ),
    msg("Open Diff beside Git to review each change before staging."),
  ],
  file: [
    msg(
      "Choose a project folder and open a file. Select a passage to share only the part you want to discuss.",
    ),
    msg(
      "Keep the conversation beside the editor. Use a selection tool to transform text before sharing it.",
    ),
  ],
  diff: [
    msg(
      "Choose a changed file to compare the old and new lines. Look through each change before applying or discarding it.",
    ),
    msg("Use Git for staging and the editor for corrections."),
  ],
  pr: [
    msg(
      "Choose a repository and a pull request to inspect the proposed changes, discussion and checks. The repository needs a connected provider.",
    ),
    msg("Open the diff to check the lines behind a review comment."),
  ],
  observation: [
    msg(
      "Choose a subscription to see its latest events. Set up sources and access in Environment monitoring.",
    ),
    msg(
      "Use an automation when a change should start work. Viewing events alone does not start a Bot.",
    ),
  ],
  workflow: [
    msg(
      "Choose a workflow and review its inputs before starting. When a step pauses for a decision, review its result before continuing.",
    ),
    msg("Use Observations to follow the events that lead to work."),
  ],
  preview: [
    msg(
      "Start your site in the project, then open its local address to check the result while you work.",
    ),
    msg("Keep the editor and preview side by side to compare changes."),
  ],
  terminal: [
    msg(
      "Check the active directory before running commands. Output stays in the terminal until you choose what to share.",
    ),
    msg("Use the terminal to start a local site, then open it in Browser Preview."),
  ],
  device: [
    msg(
      "Review the devices linked to this Host and their current connection state before choosing a device for a task.",
    ),
    msg("Check device availability before starting a workflow that needs it."),
  ],
  issue: [
    msg(
      "Open an issue in the connected repository to read the discussion, reply or update its status.",
    ),
    msg("Keep a related pull request open alongside the issue to compare the proposed fix."),
  ],
  artifact: [
    msg(
      "Choose a conversation deliverable and inspect its versions. Check the content before deciding which version to keep.",
    ),
    msg("Keep the original conversation visible while reviewing a deliverable."),
  ],
} satisfies Record<
  (typeof VIEW_PREVIEW_ORDER)[number],
  readonly [ReturnType<typeof msg>, ReturnType<typeof msg>]
>;

export function OfficialViewGuide({ id }: { id: string }) {
  const t = useMessages();
  const key = VIEW_PREVIEW_ORDER.find((view) => view === id);
  if (!key) return null;
  const [start, pair] = guides[key];
  return (
    <>
      <div data-view-info="">
        <strong>
          <T>Getting started</T>
        </strong>
        <p>{t(start)}</p>
      </div>
      <div data-view-info="">
        <strong>
          <T>Works well with</T>
        </strong>
        <p>{t(pair)}</p>
      </div>
    </>
  );
}
