import { createContext, use, type ReactNode } from "react";

export interface CloudAccountContextValue {
  readonly available: boolean;
  readonly isLoaded: boolean;
  readonly signedIn: boolean;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly photoUrl: string | null;
  readonly signInWithGoogle: (() => void) | undefined;
  readonly signOut: (() => Promise<void>) | undefined;
}

const DEFAULT_CLOUD_ACCOUNT: CloudAccountContextValue = {
  available: false,
  isLoaded: true,
  signedIn: false,
  email: null,
  displayName: null,
  photoUrl: null,
  signInWithGoogle: undefined,
  signOut: undefined,
};

const CloudAccountContext = createContext<CloudAccountContextValue>(DEFAULT_CLOUD_ACCOUNT);

export function CloudAccountProvider({
  value,
  children,
}: {
  readonly value: CloudAccountContextValue;
  readonly children: ReactNode;
}) {
  return <CloudAccountContext.Provider value={value}>{children}</CloudAccountContext.Provider>;
}

export function useCloudAccount(): CloudAccountContextValue {
  return use(CloudAccountContext);
}
