/** Trusted in-process providers. A dependency declaration is not an access grant. */
export interface SourceExtension<Config, Service extends object> {
  readonly apiVersion: 1;
  readonly id: string;
  readonly requires?: readonly string[];
  readonly activate: (
    config: Config,
    context: {
      readonly services: ReadonlyMap<string, unknown>;
      readonly onDispose: (release: () => void | Promise<void>) => void;
    },
  ) => Service;
}

/** A service protocol is independent of the extension release providing it. */
export interface DocumentServiceRef {
  readonly name: string;
  readonly major: number;
}

export interface DocumentServiceManifest {
  readonly apiVersion: 1;
  readonly id: string;
  readonly version: string;
  readonly provides: DocumentServiceRef;
  /** The original authorized material or the output of one declared prerequisite. */
  readonly input: "document" | DocumentServiceRef;
}

/** Trusted local transforms receive only text, never a principal or a resource handle. */
export interface DocumentExtension<Config> extends DocumentServiceManifest {
  readonly configure: (raw: unknown) => Config;
  readonly activate: (
    config: Config,
    context: { readonly onDispose: (release: () => void | Promise<void>) => void },
  ) => (
    text: string,
  ) => string | import("effect/Effect").Effect<string, { readonly reason: string }>;
}
