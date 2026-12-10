import type { BrowserWindow, WebContents } from 'electron';

/**
 * Safely checks whether a WebContents currently owns a live, non-crashed main frame
 * capable of receiving IPC messages without throwing "Render frame was disposed".
 */
export function isWebContentsReady(wc: WebContents | null | undefined): wc is WebContents {
  if (!wc || wc.isDestroyed()) return false;
  if (typeof wc.isCrashed === 'function' && wc.isCrashed()) return false;
  try {
    const url = typeof wc.getURL === 'function' ? wc.getURL() : '';
    if (url.startsWith('devtools://') || url.startsWith('chrome-error://')) {
      return false;
    }
    const frame = (wc as unknown as { mainFrame?: { isDestroyed?: () => boolean } }).mainFrame;
    if (!frame) return false;
    if (typeof frame.isDestroyed === 'function' && frame.isDestroyed()) return false;
  } catch {
    return false;
  }
  return true;
}

/**
 * Sends an IPC payload to a WebContents only when its main frame is live.
 */
export function safeSendToWebContents(
  wc: WebContents | null | undefined,
  channel: string,
  ...args: unknown[]
): boolean {
  if (!isWebContentsReady(wc)) return false;
  try {
    wc.send(channel, ...args);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends an IPC payload to a BrowserWindow only when both the window and its main frame are live.
 */
export function safeSendToWindow(
  win: BrowserWindow | null | undefined,
  channel: string,
  ...args: unknown[]
): boolean {
  if (!win || win.isDestroyed()) return false;
  return safeSendToWebContents(win.webContents, channel, ...args);
}
