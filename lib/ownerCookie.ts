/**
 * Tells the menus to list the owner's pages. Only a hint, set beside the real cookie
 * (lib/owner.ts), which the browser's scripts cannot read: every private page checks that one
 * on the server, so setting this by hand shows links and nothing behind them.
 */
export const OWNER_HINT = "fbb_owner_ui";

export const ownerHint = (): boolean =>
  typeof document !== "undefined" && document.cookie.split("; ").includes(`${OWNER_HINT}=1`);

/** Pages only the owner can open. */
export const OWNER_PAGES = ["/agent", "/draft", "/draft-recap", "/history", "/history/players", "/history/head-to-head", "/history/managers", "/history/matchups"];
