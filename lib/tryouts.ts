"use client";

import { useSyncExternalStore } from "react";

/**
 * TRY-OUTS (owner, 2026-12-20 rework: "I don't like the way we test people"). The players
 * you are testing this visit, shared by the two schedule sections on the page: Try on a
 * Streamers row puts him on the Week Planner's grid as a dashed row, where you set the
 * day and the drop and see what he does to your week before adding him to the plan.
 * Kept in memory only - a try-out is a question, the plan is the answer.
 */
let list: string[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const tryouts = {
  add(name: string) {
    if (!list.includes(name)) list = [...list, name];
    emit();
  },
  remove(name: string) {
    list = list.filter((n) => n !== name);
    emit();
  },
};

export function useTryouts(): string[] {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => list,
    () => EMPTY
  );
}
const EMPTY: string[] = [];
