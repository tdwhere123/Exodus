import type { PolicyLayer, PolicyMaterials, ToolRiskClass } from "./types.js";

export type PolicyLayerInput = {
  allowedTools?: readonly string[];
  deniedTools?: readonly string[];
  allowedRiskClasses?: readonly ToolRiskClass[];
  capabilities?: readonly string[];
};

function toLayer(input: PolicyLayerInput = {}): PolicyLayer {
  const layer: PolicyLayer = {
    allowedTools: new Set(input.allowedTools ?? []),
  };
  if (input.deniedTools) {
    (layer as { deniedTools?: ReadonlySet<string> }).deniedTools = new Set(
      input.deniedTools,
    );
  }
  if (input.allowedRiskClasses) {
    (layer as { allowedRiskClasses?: ReadonlySet<ToolRiskClass> }).allowedRiskClasses =
      new Set(input.allowedRiskClasses);
  }
  if (input.capabilities) {
    (layer as { capabilities?: ReadonlySet<string> }).capabilities = new Set(
      input.capabilities,
    );
  }
  return layer;
}

export type CreatePolicyAuthorityInput = {
  global?: PolicyLayerInput;
  workspace?: PolicyLayerInput;
  agent?: PolicyLayerInput;
  workItem?: PolicyLayerInput;
  worker?: PolicyLayerInput;
  /** Initial admitted schema fingerprints (name → schemaHash). */
  admittedSchemaByTool?: ReadonlyMap<string, string> | Record<string, string>;
  revision?: number;
};

/**
 * Live Policy authority. Consumers must re-read via snapshot()/authorize path
 * on every new tool invoke so revoke takes effect immediately for new actions.
 */
export type PolicyAuthority = {
  snapshot(): PolicyMaterials;
  /** Bump revision and mark revoked — new invokes must fail with status revoked. */
  revoke(): PolicyMaterials;
  /** Replace layers (bumps revision). Does not auto-admit newly listed tools' schemas. */
  replaceLayers(partial: CreatePolicyAuthorityInput): PolicyMaterials;
  /** Explicitly admit current schema for a tool (after selection / re-approval). */
  admitToolSchema(toolName: string, schemaHash: string): PolicyMaterials;
  /** Drop admission for a tool (e.g. after schema change detected). */
  clearToolAdmission(toolName: string): PolicyMaterials;
};

function mapFrom(
  value: ReadonlyMap<string, string> | Record<string, string> | undefined,
): Map<string, string> {
  if (!value) return new Map();
  if (value instanceof Map) return new Map(value);
  return new Map(Object.entries(value));
}

export function createPolicyAuthority(
  input: CreatePolicyAuthorityInput = {},
): PolicyAuthority {
  let revision = input.revision ?? 1;
  let revoked = false;
  let global = toLayer(input.global);
  let workspace = toLayer(input.workspace);
  let agent = toLayer(input.agent);
  let workItem = toLayer(input.workItem);
  let worker: PolicyLayer | undefined = input.worker ? toLayer(input.worker) : undefined;
  let admittedSchemaByTool = mapFrom(input.admittedSchemaByTool);

  const snap = (): PolicyMaterials => {
    const materials: PolicyMaterials = {
      revision,
      revoked,
      global,
      workspace,
      agent,
      workItem,
      admittedSchemaByTool: new Map(admittedSchemaByTool),
    };
    if (worker) {
      (materials as { worker?: PolicyLayer }).worker = worker;
    }
    return materials;
  };

  return {
    snapshot: snap,
    revoke() {
      revoked = true;
      revision += 1;
      return snap();
    },
    replaceLayers(partial) {
      if (partial.global) global = toLayer(partial.global);
      if (partial.workspace) workspace = toLayer(partial.workspace);
      if (partial.agent) agent = toLayer(partial.agent);
      if (partial.workItem) workItem = toLayer(partial.workItem);
      if (partial.worker !== undefined) {
        worker = partial.worker ? toLayer(partial.worker) : undefined;
      }
      if (partial.admittedSchemaByTool) {
        admittedSchemaByTool = mapFrom(partial.admittedSchemaByTool);
      }
      revision += 1;
      // Replacing layers does not clear revoke; caller must create a fresh authority to un-revoke.
      return snap();
    },
    admitToolSchema(toolName, schemaHash) {
      admittedSchemaByTool.set(toolName, schemaHash);
      revision += 1;
      return snap();
    },
    clearToolAdmission(toolName) {
      admittedSchemaByTool.delete(toolName);
      revision += 1;
      return snap();
    },
  };
}

/** Intersect allowlists across layers; explicit deny wins. */
export function intersectAllowedTools(materials: PolicyMaterials): {
  allowed: Set<string>;
  denied: Set<string>;
} {
  const layers: PolicyLayer[] = [
    materials.global,
    materials.workspace,
    materials.agent,
    materials.workItem,
  ];
  if (materials.worker) layers.push(materials.worker);

  const denied = new Set<string>();
  for (const layer of layers) {
    if (layer.deniedTools) {
      for (const name of layer.deniedTools) denied.add(name);
    }
  }

  let allowed: Set<string> | null = null;
  for (const layer of layers) {
    const next = new Set<string>(layer.allowedTools);
    if (allowed === null) {
      allowed = next;
    } else {
      const prev: Set<string> = allowed;
      allowed = new Set<string>([...prev].filter((n) => next.has(n)));
    }
  }
  const result = allowed ?? new Set<string>();
  for (const d of denied) result.delete(d);
  return { allowed: result, denied };
}

export function intersectCapabilities(materials: PolicyMaterials): Set<string> {
  const layers: PolicyLayer[] = [
    materials.global,
    materials.workspace,
    materials.agent,
    materials.workItem,
  ];
  if (materials.worker) layers.push(materials.worker);

  let caps: Set<string> | null = null;
  for (const layer of layers) {
    const layerCaps = new Set<string>(layer.capabilities ?? []);
    if (caps === null) {
      caps = layerCaps;
    } else {
      const prev: Set<string> = caps;
      caps = new Set<string>([...prev].filter((c) => layerCaps.has(c)));
    }
  }
  return caps ?? new Set<string>();
}

export function intersectRiskClasses(
  materials: PolicyMaterials,
): Set<ToolRiskClass> | undefined {
  const layers: PolicyLayer[] = [
    materials.global,
    materials.workspace,
    materials.agent,
    materials.workItem,
  ];
  if (materials.worker) layers.push(materials.worker);

  let risks: Set<ToolRiskClass> | undefined;
  let any = false;
  for (const layer of layers) {
    if (!layer.allowedRiskClasses) continue;
    any = true;
    if (!risks) {
      risks = new Set<ToolRiskClass>(layer.allowedRiskClasses);
    } else {
      const prev: Set<ToolRiskClass> = risks;
      const allow = layer.allowedRiskClasses;
      risks = new Set<ToolRiskClass>([...prev].filter((r) => allow.has(r)));
    }
  }
  return any ? risks : undefined;
}
