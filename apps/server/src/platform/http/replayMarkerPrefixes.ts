export const CLOUD_MINT_NONCE_PREFIX = "cloud-mint-nonce-";
export const CLOUD_MINT_JTI_PREFIX = "cloud-mint-jti-";
export const CLOUD_HEALTH_NONCE_PREFIX = "cloud-health-nonce-";
export const CLOUD_HEALTH_JTI_PREFIX = "cloud-health-jti-";

export const CLOUD_REPLAY_MARKER_PREFIXES = [
  CLOUD_MINT_NONCE_PREFIX,
  CLOUD_MINT_JTI_PREFIX,
  CLOUD_HEALTH_NONCE_PREFIX,
  CLOUD_HEALTH_JTI_PREFIX,
] as const;
