import { ManagedSkillFiles } from "@exodus/contracts/bot";
import { managedSkillDigest } from "@exodus/shared/exodusSkills";
import * as Schema from "effect/Schema";

const checkedFiles = Schema.decodeSync(ManagedSkillFiles);

/** Prepare a user-selected directory for inspection and ManageSkillPackageCommand.
 * The caller strips the selected root only. Unknown files must not be silently uploaded. */
export function prepareSkillDirectory(selection: ManagedSkillFiles) {
  const documents = selection.filter((file) => file.path === "SKILL.md");
  const document = documents[0]?.contents;
  if (documents.length !== 1 || !document) throw new Error("Select one root SKILL.md");
  const resources = selection.filter((file) => file.path !== "SKILL.md");
  if (!resources.length) {
    managedSkillDigest(document);
    return { document };
  }
  const files = checkedFiles(resources);
  return { document, directory: { files, digest: managedSkillDigest(document, files) } };
}
