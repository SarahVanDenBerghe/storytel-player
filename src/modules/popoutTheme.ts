import { BrowserWindow } from 'electron';
import * as path from 'path';
import { storeManager } from './store';
import { POPOUT_INSET, shrink } from './window';

type Theme = 'light' | 'dark';
type Mode = 'dynamic' | 'static';

/**
 * The read-along pop-out's theme. In dynamic mode it is remembered per app
 * whose window sits behind the pop-out; in static mode it is always the default.
 */
export interface PopoutThemeState {
  mode: Mode;
  defaultTheme: Theme;
  /** The theme the pop-out should show now. */
  theme: Theme;
  /** The app behind the pop-out; null in static mode or when nothing is behind it. */
  app: string | null;
}

// Storage:
//   readAlong.popoutTheme     'light' | 'dark' - the default theme (anything else reads as dark)
//   readAlong.popoutThemeMode 'dynamic' | 'static' - missing reads as dynamic
//   readAlong.popoutAppThemes Record<app owner name, 'light' | 'dark'>. App names can
//     contain dots ("zoom.us"), which electron-store reads as paths, so the map is
//     always read and written as one whole object under this single key.
const DEFAULT_THEME_KEY = 'readAlong.popoutTheme';
const MODE_KEY = 'readAlong.popoutThemeMode';
const APP_THEMES_KEY = 'readAlong.popoutAppThemes';
const POLL_MS = 500;

const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark';
const isMode = (value: unknown): value is Mode => value === 'dynamic' || value === 'static';
const readMode = (): Mode => (storeManager.get(MODE_KEY) === 'static' ? 'static' : 'dynamic');
const readDefaultTheme = (): Theme => (storeManager.get(DEFAULT_THEME_KEY) === 'light' ? 'light' : 'dark');
const readAppThemes = (): Record<string, Theme> => {
  const value = storeManager.get(APP_THEMES_KEY);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
};

// macOS: native/window-at.c, loaded on first use. null once it turned out unavailable.
let appAt: ((x: number, y: number) => string | null) | null | undefined;
let warned = false;
const warnOnce = (error: unknown) => {
  if (warned) return;
  warned = true;
  console.warn('Read along: cannot tell which app is behind the pop-out:', error);
};

/** The app whose window is under the centre of the pop-out's visible box, or null. */
function appBehind(popout: BrowserWindow): string | null {
  if (appAt === undefined) {
    appAt = null;
    if (process.platform === 'darwin') {
      try {
        appAt = require(path.join(__dirname, '../window-at.node')).appAt;
      } catch (error) {
        warnOnce(error);
      }
    }
  }
  if (!appAt) return null;
  try {
    const box = shrink(popout.getBounds(), POPOUT_INSET);
    const app = appAt(box.x + box.width / 2, box.y + box.height / 2);
    return typeof app === 'string' && app ? app : null;
  } catch (error) {
    warnOnce(error);
    return null;
  }
}

/**
 * Resolves the pop-out's theme, polls the app behind it while the pop-out is
 * open in dynamic mode, and sends 'readAlong:popout-theme' to every window
 * when the resolved theme or app changes.
 */
export class PopoutTheme {
  private timer: NodeJS.Timeout | null = null;
  private last: { theme: Theme; app: string | null } | null = null;

  constructor(private getPopout: () => BrowserWindow | null) {}

  /** The current state, with a fresh lookup of the app behind the pop-out. */
  state(): PopoutThemeState {
    const mode = readMode();
    const defaultTheme = readDefaultTheme();
    const popout = this.getPopout();
    const app = mode === 'dynamic' && popout ? appBehind(popout) : null;
    const saved = app ? readAppThemes()[app] : undefined;
    return { mode, defaultTheme, theme: isTheme(saved) ? saved : defaultTheme, app };
  }

  /** Flips the theme shown now: for the app behind the pop-out, or else the default. */
  toggle(): PopoutThemeState {
    const current = this.state();
    const next: Theme = current.theme === 'light' ? 'dark' : 'light';
    const forApp = current.mode === 'dynamic' && current.app !== null;
    if (forApp) storeManager.set(APP_THEMES_KEY, { ...readAppThemes(), [current.app as string]: next });
    else storeManager.set(DEFAULT_THEME_KEY, next);
    const state = { ...current, theme: next, defaultTheme: forApp ? current.defaultTheme : next };
    this.broadcast(state);
    return state;
  }

  /** Saves the mode and/or default theme; throws on invalid input. */
  setSettings(patch: unknown): PopoutThemeState {
    const { mode, defaultTheme } = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
    if (!patch || typeof patch !== 'object' || (mode !== undefined && !isMode(mode))
      || (defaultTheme !== undefined && !isTheme(defaultTheme))) {
      throw new Error('Invalid pop-out theme settings');
    }
    if (mode !== undefined) storeManager.set(MODE_KEY, mode);
    if (defaultTheme !== undefined) storeManager.set(DEFAULT_THEME_KEY, defaultTheme);
    if (readMode() === 'dynamic') this.start();
    else this.stop();
    const state = this.state();
    this.broadcast(state);
    return state;
  }

  /** Starts polling; call when the pop-out opens. No-op in static mode or without a pop-out. */
  start(): void {
    if (this.timer || !this.getPopout() || readMode() !== 'dynamic') return;
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  /** Stops polling; call when the pop-out closes. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.last = null;
  }

  // A hidden (minimized) pop-out is skipped: nothing is looked up until it shows again.
  private poll(): void {
    const popout = this.getPopout();
    if (!popout) {
      this.stop();
      return;
    }
    if (!popout.isVisible()) return;
    // The theme only changes with the app (toggle and settings broadcast themselves),
    // so the store is read only when the app behind the pop-out changed.
    if (this.last && appBehind(popout) === this.last.app) return;
    const state = this.state();
    if (state.mode !== 'dynamic') {
      this.stop();
      return;
    }
    if (!this.last || state.theme !== this.last.theme || state.app !== this.last.app) this.broadcast(state);
  }

  private broadcast(state: PopoutThemeState): void {
    this.last = { theme: state.theme, app: state.app };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('readAlong:popout-theme', state);
    }
  }
}
