import { ORCHESTRATION_PROTOCOL_HEADER, SCHEMA_FINGERPRINT_HEADER } from "@exodus/contracts/host";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "dpop",
  ORCHESTRATION_PROTOCOL_HEADER,
  SCHEMA_FINGERPRINT_HEADER,
] as const;

export const DESKTOP_RENDERER_ORIGINS = ["exodus://app", "exodus-dev://app"] as const;

/** MCP refuses every browser Origin with 403, so the browser CORS layer must not answer for it. */
export const MCP_HTTP_PATH = "/mcp";
