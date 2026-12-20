// Integration with the arcade launcher (https://github.com/rom/arcadelauncher).
//
// Inside the launcher the game runs in an iframe and the launcher's bridge
// script (injected before our scripts) handles "hold Esc to leave",
// gamepad remapping and boss mode. We cooperate with it:
//   * Esc is a short tap = pause in BrickBreaker, so the bridge can still
//     time a long hold for "exit".
//   * The "Back to the arcade" menu item dispatches an Escape keydown and
//     keeps it held; the bridge's capture listener sees it and, after the
//     configured hold time, posts "exit" to the launcher.
//   * Scores are POSTed to /api/highscores; the bridge reports the round as
//     finished to the launcher.
//   * When the bridge freezes the game (boss mode) it reports the page as
//     hidden; we pause on visibilitychange.
// Outside the launcher, "Quit" returns to a configured URL (server
// -launcher-url, or ?return= on the page URL, same-origin or http(s) only).

export const framed = (() => {
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
})();

let syntheticEsc = false;

/** True while our own synthetic Escape is being held for the bridge. */
export function isSyntheticEscape(): boolean {
  return syntheticEsc;
}

function safeReturnUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, window.location.href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
  } catch {
    return null;
  }
}

export function returnUrl(serverUrl?: string): string | null {
  const q = new URLSearchParams(window.location.search).get('return');
  return safeReturnUrl(q) ?? safeReturnUrl(serverUrl);
}

/** Can the player leave the game for a launcher? */
export function canQuit(serverUrl?: string): boolean {
  return framed || !!returnUrl(serverUrl);
}

/** Leave the game: back to the arcade frame, or to the return URL. */
export function quitToLauncher(serverUrl?: string): void {
  if (framed) {
    syntheticEsc = true;
    const ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
    try {
      Object.defineProperty(ev, 'keyCode', { get: () => 27 });
    } catch {
      /* ignore */
    }
    window.dispatchEvent(ev);
    // If no bridge is listening (framed by something else) release after a while.
    window.setTimeout(() => {
      syntheticEsc = false;
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true }));
    }, 4000);
    return;
  }
  const url = returnUrl(serverUrl);
  if (url) window.location.href = url;
}
