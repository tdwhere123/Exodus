import { createContext } from "react";

/** Shared reading preference. A file or diff can still override it for its own lifetime. */
export const CodeDisplayContext = createContext<{
  readonly wordWrap: boolean;
  readonly diffLayout: "stacked" | "split";
  readonly diffColorScheme: "red-green" | "blue-orange";
}>({ wordWrap: true, diffLayout: "stacked", diffColorScheme: "red-green" });
