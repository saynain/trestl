import type { User } from '../../shared/types';

type Profile = Pick<User, 'id' | 'workspaceId' | 'role'>;
export type ItemLayout = 'side-panel' | 'centered' | 'page';
export interface Favorite {
  kind: 'project' | 'view';
  id: string;
}
export interface UiPreferences {
  itemLayout: ItemLayout;
  zenMode: boolean;
  hideAgentHints?: boolean;
  favorites: Favorite[];
}
export const defaultUiPreferences: UiPreferences = {
  itemLayout: 'side-panel',
  zenMode: false,
  favorites: [],
};
const uiKey = (user: Profile) => `trestl.ui.v1.${user.id}`;
export function readUiPreferences(user: Profile): UiPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(uiKey(user)) || 'null');
    const favorites: Favorite[] = [];
    if (Array.isArray(saved?.favorites)) {
      for (const entry of saved.favorites) {
        if (
          entry &&
          (entry.kind === 'project' || entry.kind === 'view') &&
          typeof entry.id === 'string' &&
          entry.id.length > 0 &&
          !favorites.some((favorite) => favorite.kind === entry.kind && favorite.id === entry.id)
        )
          favorites.push({ kind: entry.kind, id: entry.id });
      }
    }
    return {
      itemLayout:
        saved?.itemLayout === 'centered' || saved?.itemLayout === 'page'
          ? saved.itemLayout
          : 'side-panel',
      zenMode: saved?.zenMode === true,
      ...(saved?.hideAgentHints === true ? { hideAgentHints: true } : {}),
      favorites,
    };
  } catch {
    return { ...defaultUiPreferences, favorites: [] };
  }
}
export function saveUiPreferences(user: Profile, preferences: UiPreferences) {
  try {
    localStorage.setItem(uiKey(user), JSON.stringify(preferences));
  } catch {
    /* Preferences may be unavailable in private browsing. */
  }
}
/** Subscribe to appearance changes made by the host or another browser tab. */
export function subscribeAppearance(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('storage', listener);
  return () => {
    observer.disconnect();
    window.removeEventListener('storage', listener);
  };
}
const themeKey = (user: Profile) => `trestl.theme.v1.${user.id}`;
export function readTheme(user: Profile): string {
  const fallback = import.meta.env?.VITE_TRESTL_DESKTOP === 'true' ? 'system' : 'light';
  try {
    const saved = localStorage.getItem(themeKey(user));
    // Preserve the original administrator's pre-profile preference only.
    const legacy = !user.workspaceId || user.workspaceId === 'default';
    const value =
      saved ?? (legacy && user.role === 'admin' ? localStorage.getItem('trestl-theme') : null);
    return value === 'light' || value === 'dark' || value === 'system' ? value : fallback;
  } catch {
    return fallback;
  }
}
export function saveTheme(user: Profile, theme: string) {
  try {
    localStorage.setItem(themeKey(user), theme);
  } catch {
    /* Preferences may be unavailable in private browsing. */
  }
}

export type CanvasTheme = 'light' | 'dark';
const canvasThemeKey = (user: Profile) => `trestl.canvas-theme.v1.${user.id}`;
export function readCanvasTheme(user: Profile): CanvasTheme {
  try {
    return localStorage.getItem(canvasThemeKey(user)) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}
export function saveCanvasTheme(user: Profile, theme: CanvasTheme) {
  try {
    localStorage.setItem(canvasThemeKey(user), theme);
  } catch {
    /* The editor still switches theme when browser storage is unavailable. */
  }
}

/** Sidebar width, resized from its right edge. */
export const SIDEBAR_WIDTH = { min: 208, max: 360, default: 244 };
const sidebarWidthKey = (user: Profile) => `trestl.sidebar-width.v1.${user.id}`;
export const clampSidebarWidth = (width: number) =>
  Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)));
export function readSidebarWidth(user: Profile): number {
  try {
    const saved = Number(localStorage.getItem(sidebarWidthKey(user)));
    return saved ? clampSidebarWidth(saved) : SIDEBAR_WIDTH.default;
  } catch {
    return SIDEBAR_WIDTH.default;
  }
}
export function saveSidebarWidth(user: Profile, width: number) {
  try {
    if (width === SIDEBAR_WIDTH.default) localStorage.removeItem(sidebarWidthKey(user));
    else localStorage.setItem(sidebarWidthKey(user), String(width));
  } catch {
    /* The sidebar still resizes when browser storage is unavailable. */
  }
}
