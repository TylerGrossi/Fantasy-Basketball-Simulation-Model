"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { LeagueFormat } from "./format";

/** The picked format, for components deep in a page (the Player Card's sheets). */
const FormatContext = createContext<LeagueFormat | undefined>(undefined);

export function FormatProvider({ format, children }: { format?: LeagueFormat; children: ReactNode }) {
  return <FormatContext.Provider value={format}>{children}</FormatContext.Provider>;
}

export const useFormat = () => useContext(FormatContext);
