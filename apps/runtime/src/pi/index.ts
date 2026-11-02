/**
 * Sole Pi reference surface for the Exodus runtime.
 * Other packages and apps/runtime modules outside this directory must not import Pi.
 */

export {
  openPiHost,
  resumePiHost,
  isWriterHeld,
  BACKGROUND_CONTEXT,
  type OpenHostOptions,
  type PiHost,
  type StorageBackend,
} from "./host.js";

export {
  buildRegistry,
  basePromptExtension,
  pingTool,
  pingExtension,
  defineExtension,
  defineTool,
  section,
  createRegistry,
} from "./extensions.js";

export {
  createToolPolicy,
  toolPolicyFromAuthority,
  filterToolsByPolicy,
  createNodeEnvFactory,
  createSecureEnvFactory,
  SecureLocalExecutionEnv,
  type ToolPolicy,
  type ExecutionEnv,
  type EnvTarget,
  type SecureLocalEnvOptions,
} from "./policy-env.js";

export {
  applyConfigWhenIdle,
  stageConfig,
  type AgentConfigSnapshot,
} from "./config.js";

export {
  mapConversation,
  mapConversationId,
  mapEntry,
  mapTask,
  mapSettledTask,
  toWorkOutcomeSketch,
  type ConversationDto,
  type EntryDto,
  type TaskDto,
  type SettledTaskDto,
} from "./dto-map.js";

export { FakeMemory, snapshotFingerprint, newSourceRef } from "./memory/fake-memory.js";
export type {
  MemoryPrincipal,
  BoundedMemoryItem,
  ContextSnapshot,
  ResolveContextInput,
  MemoryBridge,
} from "./memory/types.js";
export {
  createSnapshotInjectExtension,
  injectMemorySegment,
  CONTEXT_SNAPSHOT_MEMO,
  MEMORY_SECTION_MARKER,
  type SnapshotInjectOptions,
} from "./memory/snapshot-inject.js";

export { piDeliveryDepsFromHarness } from "./delivery-deps.js";

export {
  createCodingProfile,
  codingProfileManifest,
  CODING_PROFILE_EXTENSION_NAME,
  createSearchTools,
  createGrepTool,
  createFindTool,
  createLsTool,
  createCodingBudgetTracker,
  CodingBudgetExceededError,
  loadProjectAgentsFiles,
  loadPromptTemplates,
  AGENTS_FILENAME_PRIORITY,
  CODING_SECTION_ORDER,
  SEARCH_TOOL_NAMES,
  DURABLE_CODING_TOOL_NAMES,
  type CodingProfile,
  type CodingProfileOptions,
  type CodingBudgetLimits,
  type CodingBudgetTracker,
  type CodingContextBundle,
} from "./coding/index.js";

export {
  openProfilePiWire,
  type ProfilePiWire,
  type OpenProfilePiWireOptions,
} from "./profile-wire.js";

