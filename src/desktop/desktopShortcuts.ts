import { create } from 'zustand';

import { getDesktopApi } from '@/utils/desktopBridge';

export type DesktopShortcutAction =
  | 'nextPage'
  | 'prevPage'
  | 'toggleToc'
  | 'stealthToggle'
  | 'bossKey'
  | 'backToShelf';

export type DesktopShortcutConfig = Record<DesktopShortcutAction, string>;

export interface ShortcutMeta {
  action: DesktopShortcutAction;
  label: string;
  desc: string;
  isGlobal?: boolean;
}

export const DEFAULT_DESKTOP_SHORTCUTS: DesktopShortcutConfig = {
  nextPage: 'ArrowRight',
  prevPage: 'ArrowLeft',
  toggleToc: 'T',
  stealthToggle: 'Alt+M',
  bossKey: 'Alt+H',
  backToShelf: 'Escape',
};

export const DESKTOP_SHORTCUT_META: ShortcutMeta[] = [
  {
    action: 'nextPage',
    label: '下一页',
    desc: '小说与漫画向后翻页（滚轮与空格键仍可辅助翻页）',
  },
  {
    action: 'prevPage',
    label: '上一页',
    desc: '小说与漫画向前翻页',
  },
  {
    action: 'toggleToc',
    label: '展开 / 收起目录',
    desc: '在小说或漫画阅读页中快速开关左侧目录栏',
  },
  {
    action: 'stealthToggle',
    label: '摸鱼小窗开关',
    desc: '切换置顶半透明紧凑窗口（再次按下还原）',
  },
  {
    action: 'bossKey',
    label: '全局老板键',
    desc: '在 Windows 任意窗口下隐藏或呼出闪耀之书（支持系统级冲突检测）',
    isGlobal: true,
  },
  {
    action: 'backToShelf',
    label: '返回书架 / 关闭弹窗',
    desc: '关闭当前弹窗，或在阅读页返回书架',
  },
];

const RESERVED_SYSTEM_COMBOS = new Set([
  'Alt+F4',
  'Ctrl+Alt+Delete',
  'Ctrl+Shift+Escape',
  'Ctrl+W',
  'Ctrl+Q',
  'Ctrl+R',
  'Alt+Tab',
]);

const STORAGE_KEY = 'easyread_desktop_shortcuts_v1';

const MODIFIER_ONLY_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'Process',
  'Unidentified',
]);

function normalizePrimaryKey(rawKey: string): string | null {
  if (!rawKey || MODIFIER_ONLY_KEYS.has(rawKey)) return null;
  if (rawKey === ' ' || rawKey === 'Spacebar') return 'Space';
  if (rawKey === 'Esc') return 'Escape';
  if (rawKey.length === 1) {
    if (/[a-zA-Z]/.test(rawKey)) return rawKey.toUpperCase();
    return rawKey;
  }
  if (/^F([1-9]|1[0-2])$/i.test(rawKey)) {
    return rawKey.toUpperCase();
  }
  const known: Record<string, string> = {
    ArrowRight: 'ArrowRight',
    ArrowLeft: 'ArrowLeft',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Escape: 'Escape',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    Space: 'Space',
  };
  return known[rawKey] ?? rawKey;
}

export function normalizeShortcutString(combo: string): string {
  const parts = combo
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  let hasCtrl = false;
  let hasAlt = false;
  let hasShift = false;
  let primary: string | null = null;

  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'commandorcontrol' || low === 'cmdorctrl') {
      hasCtrl = true;
    } else if (low === 'alt' || low === 'option') {
      hasAlt = true;
    } else if (low === 'shift') {
      hasShift = true;
    } else {
      primary = normalizePrimaryKey(part);
    }
  }

  if (!primary) return '';
  const ordered: string[] = [];
  if (hasCtrl) ordered.push('Ctrl');
  if (hasAlt) ordered.push('Alt');
  if (hasShift) ordered.push('Shift');
  ordered.push(primary);
  return ordered.join('+');
}

export function keyboardEventToShortcut(e: {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): string | null {
  const primary = normalizePrimaryKey(e.key);
  if (!primary) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(primary);
  return parts.join('+');
}

export function matchesShortcut(
  e: {
    key: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  },
  binding: string
): boolean {
  const pressed = keyboardEventToShortcut(e);
  if (!pressed) return false;
  return pressed.toLowerCase() === normalizeShortcutString(binding).toLowerCase();
}

export function formatShortcutForDisplay(combo: string): string {
  const normalized = normalizeShortcutString(combo);
  if (!normalized) return '未设置';
  const prettyMap: Record<string, string> = {
    ArrowRight: '→',
    ArrowLeft: '←',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Escape: 'Esc',
    Space: '空格',
    PageUp: 'PgUp',
    PageDown: 'PgDn',
  };
  return normalized
    .split('+')
    .map((token) => prettyMap[token] ?? token)
    .join(' + ');
}

export function toElectronAccelerator(combo: string): string {
  const normalized = normalizeShortcutString(combo);
  if (!normalized) return '';
  const map: Record<string, string> = {
    Ctrl: 'CommandOrControl',
    ArrowRight: 'Right',
    ArrowLeft: 'Left',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    Space: 'Space',
    Escape: 'Escape',
  };
  return normalized
    .split('+')
    .map((token) => map[token] ?? token)
    .join('+');
}

export interface ShortcutConflictCheck {
  conflict: boolean;
  conflictAction?: DesktopShortcutAction;
  reason?: string;
}

/**
 * Validates a proposed shortcut binding for an action against:
 * 1. System reserved dangerous combinations (Alt+F4, Ctrl+W, etc.)
 * 2. Global Boss Key safety rules (must include Ctrl/Alt/Shift or F1-F12)
 * 3. Collisions with every other configured shortcut in EasyRead
 */
export function detectShortcutConflict(
  current: DesktopShortcutConfig,
  targetAction: DesktopShortcutAction,
  candidateRaw: string
): ShortcutConflictCheck {
  const candidate = normalizeShortcutString(candidateRaw);
  if (!candidate) {
    return { conflict: true, reason: '请按下有效的按键或组合键' };
  }

  for (const reserved of RESERVED_SYSTEM_COMBOS) {
    if (candidate.toLowerCase() === reserved.toLowerCase()) {
      return {
        conflict: true,
        reason: `「${formatShortcutForDisplay(candidate)}」为系统保留快捷键，不可绑定`,
      };
    }
  }

  if (targetAction === 'bossKey') {
    const hasModifier = /^(Ctrl|Alt|Shift)\+/.test(candidate);
    const isFnKey = /^F([1-9]|1[0-2])$/.test(candidate);
    if (!hasModifier && !isFnKey) {
      return {
        conflict: true,
        reason: '全局老板键需包含 Ctrl / Alt / Shift 组合键或 F1~F12 功能键，避免影响日常打字',
      };
    }
  }

  for (const meta of DESKTOP_SHORTCUT_META) {
    if (meta.action === targetAction) continue;
    const existing = normalizeShortcutString(current[meta.action]);
    if (existing && existing.toLowerCase() === candidate.toLowerCase()) {
      return {
        conflict: true,
        conflictAction: meta.action,
        reason: `按键「${formatShortcutForDisplay(candidate)}」与「${meta.label}」冲突，请更换其他按键`,
      };
    }
  }

  return { conflict: false };
}

function readLocalShortcuts(): Partial<DesktopShortcutConfig> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Partial<DesktopShortcutConfig>) : {};
  } catch {
    return {};
  }
}

function persistShortcuts(config: DesktopShortcutConfig): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    }
  } catch {
    // Ignore localStorage quota errors
  }
  const api = getDesktopApi();
  if (api) {
    void api.saveShortcuts(config).catch(() => undefined);
  }
}

interface DesktopShortcutsStore {
  shortcuts: DesktopShortcutConfig;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  updateShortcut: (
    action: DesktopShortcutAction,
    candidate: string
  ) => Promise<{ ok: boolean; error?: string; conflictAction?: DesktopShortcutAction }>;
  resetDefaults: () => Promise<{ ok: boolean; error?: string }>;
}

export const useDesktopShortcutsStore = create<DesktopShortcutsStore>((set, get) => ({
  shortcuts: { ...DEFAULT_DESKTOP_SHORTCUTS, ...readLocalShortcuts() },
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    const local = readLocalShortcuts();
    let merged: DesktopShortcutConfig = { ...DEFAULT_DESKTOP_SHORTCUTS, ...local };
    const api = getDesktopApi();
    if (api) {
      try {
        const remote = await api.getShortcuts();
        if (remote && typeof remote === 'object') {
          const validPatch: Partial<DesktopShortcutConfig> = {};
          for (const meta of DESKTOP_SHORTCUT_META) {
            const val = remote[meta.action];
            if (typeof val === 'string' && normalizeShortcutString(val)) {
              validPatch[meta.action] = normalizeShortcutString(val);
            }
          }
          merged = { ...merged, ...validPatch };
        }
      } catch {
        // Use local defaults on error
      }
    }
    set({ shortcuts: merged, hydrated: true });
  },

  updateShortcut: async (action, candidateRaw) => {
    const normalized = normalizeShortcutString(candidateRaw);
    const current = get().shortcuts;
    const check = detectShortcutConflict(current, action, normalized);
    if (check.conflict) {
      return {
        ok: false,
        error: check.reason || '快捷键冲突',
        conflictAction: check.conflictAction,
      };
    }

    if (action === 'bossKey') {
      const api = getDesktopApi();
      if (api) {
        const accel = toElectronAccelerator(normalized);
        const res = await api.setBossKey(accel);
        if (!res.ok) {
          return {
            ok: false,
            error: res.error || `全局快捷键「${formatShortcutForDisplay(normalized)}」已被其他程序占用`,
          };
        }
      }
    }

    const next: DesktopShortcutConfig = { ...current, [action]: normalized };
    set({ shortcuts: next });
    persistShortcuts(next);
    return { ok: true };
  },

  resetDefaults: async () => {
    const api = getDesktopApi();
    if (api) {
      const accel = toElectronAccelerator(DEFAULT_DESKTOP_SHORTCUTS.bossKey);
      const res = await api.setBossKey(accel);
      if (!res.ok) {
        return {
          ok: false,
          error: res.error || '恢复默认全局老板键时检测到系统冲突',
        };
      }
    }
    const next = { ...DEFAULT_DESKTOP_SHORTCUTS };
    set({ shortcuts: next });
    persistShortcuts(next);
    return { ok: true };
  },
}));
