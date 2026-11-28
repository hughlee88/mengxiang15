"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

type Flashes = Record<string, string | null>;
const Ctx = createContext<{ get: Flashes; set: (key: string, msg: string | null) => void } | null>(null);

/**
 * Success messages that must survive a remount of the editor subtree (EditorBody is keyed by updatedAt,
 * forms by their row's updatedAt). The provider sits outside the keyed subtree.
 */
export function FlashProvider({ children }: { children: ReactNode }) {
  const [get, setAll] = useState<Flashes>({});
  const set = useCallback((key: string, msg: string | null) => setAll((s) => (s[key] === msg ? s : { ...s, [key]: msg })), []);
  return <Ctx.Provider value={{ get, set }}>{children}</Ctx.Provider>;
}

export function useFlash(key: string): [string | null, (msg: string | null) => void] {
  const c = useContext(Ctx);
  const set = c?.set;
  const setOne = useCallback((msg: string | null) => set?.(key, msg), [set, key]);
  return [c?.get[key] ?? null, setOne];
}
