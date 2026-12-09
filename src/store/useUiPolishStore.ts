import { create } from 'zustand';
import { useAppStore } from './useAppStore';

function loadSoundPreference(): boolean {
  try {
    const saved = localStorage.getItem('localnotes_sound');
    return saved === 'false' ? false : true;
  } catch {
    return true;
  }
}

export interface UiPolishState {
  soundEnabled: boolean;
  zenMode: boolean;
  prevPanels: { sidebar: boolean; right: boolean } | null;

  toggleSound: () => void;
  toggleZenMode: () => void;
  exitZenMode: () => void;
}

export const useUiPolishStore = create<UiPolishState>((set, get) => ({
  soundEnabled: loadSoundPreference(),
  zenMode: false,
  prevPanels: null,

  toggleSound: () => {
    const next = !get().soundEnabled;
    try {
      localStorage.setItem('localnotes_sound', String(next));
    } catch {
      // ignore storage errors
    }
    set({ soundEnabled: next });
  },

  toggleZenMode: () => {
    const { zenMode, prevPanels } = get();
    const app = useAppStore.getState();

    if (!zenMode) {
      const snapshot = { sidebar: app.sidebarOpen, right: app.rightPanelOpen };
      if (app.sidebarOpen) app.toggleSidebar();
      if (app.rightPanelOpen) app.toggleRightPanel();
      if (app.viewMode === 'graph') app.setViewMode('live');
      set({ zenMode: true, prevPanels: snapshot });
    } else {
      const restore = prevPanels ?? { sidebar: true, right: true };
      const cur = useAppStore.getState();
      if (cur.sidebarOpen !== restore.sidebar) cur.toggleSidebar();
      if (cur.rightPanelOpen !== restore.right) cur.toggleRightPanel();
      set({ zenMode: false, prevPanels: null });
    }
  },

  exitZenMode: () => {
    if (!get().zenMode) return;
    get().toggleZenMode();
  },
}));
