import { create } from 'zustand';
import { toast } from 'sonner';
import { invoke } from '../lib/ipc';
import type {
  AiChatHistoryItem,
  AiChatMessage,
  AiChatRequest,
  AiChatResponse,
  AiConfigPublic,
  AiConfirmResult,
  AiNoteContext,
  AiProfileInput,
  AiTestResult,
} from '../types';
import { useAppStore } from './useAppStore';

interface AiStoreState {
  config: AiConfigPublic;
  configLoaded: boolean;
  chatOpen: boolean;
  settingsOpen: boolean;
  attachActiveNote: boolean;
  messages: AiChatMessage[];
  rawHistory: Record<string, unknown>[];
  sending: boolean;
  confirmingActionId: string | null;

  loadConfig: () => Promise<void>;
  setChatOpen: (open: boolean) => void;
  toggleChat: () => void;
  openChatWithActiveNote: () => void;
  setSettingsOpen: (open: boolean) => void;
  setAttachActiveNote: (attach: boolean) => void;
  clearChat: () => void;

  saveProfile: (profile: AiProfileInput) => Promise<AiConfigPublic>;
  deleteProfile: (profileId: string) => Promise<AiConfigPublic>;
  setActiveProfile: (profileId: string) => Promise<AiConfigPublic>;
  testConnection: (profile: AiProfileInput) => Promise<AiTestResult>;

  sendMessage: (text: string) => Promise<void>;
  confirmPendingAction: (messageId: string, actionId: string, approved: boolean) => Promise<void>;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export const useAiStore = create<AiStoreState>((set, get) => ({
  config: { profiles: [], active_profile_id: null },
  configLoaded: false,
  chatOpen: false,
  settingsOpen: false,
  attachActiveNote: true,
  messages: [],
  rawHistory: [],
  sending: false,
  confirmingActionId: null,

  loadConfig: async () => {
    try {
      const cfg = await invoke<AiConfigPublic>('get_ai_config');
      set({ config: cfg, configLoaded: true });
    } catch {
      set({ configLoaded: true });
    }
  },

  setChatOpen: (open) => {
    if (open && typeof window !== 'undefined' && window.innerWidth < 1600) {
      useAppStore.getState().setRightPanelOpen(false);
    }
    set({ chatOpen: open });
    if (open && !get().configLoaded) {
      void get().loadConfig();
    }
  },

  toggleChat: () => {
    const next = !get().chatOpen;
    get().setChatOpen(next);
  },

  openChatWithActiveNote: () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1600) {
      useAppStore.getState().setRightPanelOpen(false);
    }
    set({ chatOpen: true, attachActiveNote: true });
    if (!get().configLoaded) {
      void get().loadConfig();
    }
  },

  setSettingsOpen: (open) => {
    set({ settingsOpen: open });
    if (open && !get().configLoaded) {
      void get().loadConfig();
    }
  },

  setAttachActiveNote: (attach) => set({ attachActiveNote: attach }),

  clearChat: () => set({ messages: [], rawHistory: [] }),

  saveProfile: async (profile) => {
    const updated = await invoke<AiConfigPublic>('save_ai_profile', { profile });
    set({ config: updated, configLoaded: true });
    return updated;
  },

  deleteProfile: async (profileId) => {
    const updated = await invoke<AiConfigPublic>('delete_ai_profile', { profileId });
    set({ config: updated, configLoaded: true });
    return updated;
  },

  setActiveProfile: async (profileId) => {
    const updated = await invoke<AiConfigPublic>('set_active_ai_profile', { profileId });
    set({ config: updated, configLoaded: true });
    return updated;
  },

  testConnection: async (profile) => {
    return invoke<AiTestResult>('test_ai_connection', { profile });
  },

  sendMessage: async (text) => {
    const trimmed = text.trim();
    if (!trimmed || get().sending) return;

    const userMsg: AiChatMessage = {
      id: makeId('user'),
      role: 'user',
      content: trimmed,
      createdAt: Date.now(),
    };

    const prevHistory: AiChatHistoryItem[] = get()
      .messages.filter((m) => !m.error)
      .slice(-16)
      .map((m) => ({ role: m.role, content: m.content }));

    let activeNoteCtx: AiNoteContext | null = null;
    if (get().attachActiveNote) {
      const appState = useAppStore.getState();
      const tab = appState.openTabs.find((t) => t.rel_path === appState.activeTabPath);
      if (tab && tab.kind === 'markdown') {
        activeNoteCtx = {
          path: tab.rel_path,
          content: tab.content,
        };
      }
    }

    set((state) => ({
      messages: [...state.messages, userMsg],
      sending: true,
    }));

    try {
      const request: AiChatRequest = {
        profile_id: get().config.active_profile_id,
        message: trimmed,
        history: prevHistory,
        raw_history: get().rawHistory,
        active_note: activeNoteCtx,
      };
      const resp = await invoke<AiChatResponse>('ai_chat_send', { request });
      const assistantMsg: AiChatMessage = {
        id: makeId('ai'),
        role: 'assistant',
        content: resp.reply,
        createdAt: Date.now(),
        profileName: resp.profile_name,
        modelUsed: resp.model_used,
        actionCards: resp.action_cards,
        pendingActions: resp.pending_actions,
        toolsUnsupportedHint: resp.tools_unsupported_hint ?? null,
      };
      set((state) => ({
        messages: [...state.messages, assistantMsg],
        rawHistory:
          resp.raw_messages && resp.raw_messages.length > 0
            ? resp.raw_messages
            : state.rawHistory,
        sending: false,
      }));
    } catch (err) {
      const msgText = err instanceof Error ? err.message : String(err);
      const errMsg: AiChatMessage = {
        id: makeId('ai_err'),
        role: 'assistant',
        content: msgText,
        createdAt: Date.now(),
        error: true,
      };
      set((state) => ({
        messages: [...state.messages, errMsg],
        sending: false,
      }));
      toast.error('Ошибка ИИ-ассистента', { description: msgText });
    }
  },

  confirmPendingAction: async (messageId, actionId, approved) => {
    if (get().confirmingActionId) return;
    set({ confirmingActionId: actionId });
    try {
      const res = await invoke<AiConfirmResult>('ai_confirm_action', {
        actionId,
        approved,
      });

      set((state) => ({
        confirmingActionId: null,
        messages: state.messages.map((m) => {
          if (m.id !== messageId) return m;
          const nextPending = (m.pendingActions ?? []).map((p) =>
            p.action_id === actionId
              ? { ...p, resolved: approved ? ('approved' as const) : ('cancelled' as const) }
              : p
          );
          const nextCards = res.action_card
            ? [...(m.actionCards ?? []), res.action_card]
            : m.actionCards;
          return {
            ...m,
            pendingActions: nextPending,
            actionCards: nextCards,
          };
        }),
      }));

      if (approved) {
        toast.success(res.message);
        // Закрыть вкладку, если удалена открытая заметка
        const appState = useAppStore.getState();
        if (appState.openTabs.some((t) => t.rel_path === res.path)) {
          appState.closeTab(res.path);
        }
        await appState.refreshVault();
      } else {
        toast.message(res.message);
      }
    } catch (err) {
      set({ confirmingActionId: null });
      toast.error(err instanceof Error ? err.message : String(err));
    }
  },
}));
