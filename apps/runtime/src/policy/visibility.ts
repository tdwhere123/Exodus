import {
  intersectAllowedTools,
  intersectCapabilities,
  intersectRiskClasses,
  type PolicyAuthority,
} from "./authority.js";
import type { ToolCatalog } from "./catalog.js";
import type { CallerBinding, ToolMetadata } from "./types.js";
import { authorizeToolInvocation } from "./authorize.js";

/**
 * Selection / list surfaces must only expose tools that would pass admission
 * for this caller. Hidden / unselected / schema-mismatched tools stay invisible.
 */
export function listAdmissibleTools(
  authority: PolicyAuthority,
  catalog: ToolCatalog,
  caller: CallerBinding,
): ToolMetadata[] {
  const materials = authority.snapshot();
  if (materials.revoked) return [];

  const { allowed } = intersectAllowedTools(materials);
  const caps = intersectCapabilities(materials);
  const risks = intersectRiskClasses(materials);
  const out: ToolMetadata[] = [];

  for (const name of allowed) {
    const meta = catalog.get(name);
    if (!meta) continue;
    const admitted = materials.admittedSchemaByTool.get(name);
    if (admitted === undefined || admitted !== meta.schemaHash) continue;
    if (risks && !risks.has(meta.riskClass)) continue;
    if (meta.requiredCapabilities.some((c) => !caps.has(c))) continue;
    // Reuse authorize for caller-binding / consistency (no audit noise on list).
    const decision = authorizeToolInvocation(authority, catalog, {
      toolName: name,
      caller,
      channel: "list",
    });
    if (decision.status === "allowed") out.push(meta);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
