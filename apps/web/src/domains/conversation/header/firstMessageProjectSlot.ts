import { createContext } from "react";

/** Local to one timeline: keep a single project trigger and the header's existing grant flow. */
export const FirstMessageProjectSlot = createContext<HTMLElement | null>(null);
