"use client";

import type { MouseEvent, ReactNode } from "react";

/**
 * A table row that opens the link in its first cell wherever it is pressed.
 *
 * In script, not a link stretched over the row with a pseudo-element: Safari before 27
 * ignores `position: relative` on a <tr>, so every row's stretched link covered the whole
 * SCREEN instead. On an iPad that swallowed the swipes meant for the page and the table,
 * and any tap opened the last week (owner, 2027-01-01). The real <a> stays in the cell for
 * the keyboard, and the row passes its click on, modifier keys included.
 */
export default function RowLink({ children }: { children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLTableRowElement>) => {
    if ((e.target as Element).closest("a, button")) return;
    // Selecting text in the row is not a press on it.
    if (window.getSelection()?.toString()) return;
    e.currentTarget.querySelector<HTMLAnchorElement>("a.row-link-a")?.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
      })
    );
  };
  return (
    <tr className="row-link" onClick={onClick}>
      {children}
    </tr>
  );
}
