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
