import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import {
  DEFAULT_DESKTOP_SHORTCUTS,
  detectShortcutConflict,
  formatShortcutForDisplay,
  keyboardEventToShortcut,
  matchesShortcut,
  normalizeShortcutString,
  toElectronAccelerator,
} from '@/desktop/desktopShortcuts';

describe('desktopShortcuts', () => {
  it('normalizes keyboard events and combinations consistently', () => {
    expect(keyboardEventToShortcut({ key: 'h', altKey: true })).toBe('Alt+H');
    expect(keyboardEventToShortcut({ key: 'm', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+M');
    expect(keyboardEventToShortcut({ key: ' ' })).toBe('Space');
    expect(keyboardEventToShortcut({ key: 'Control', ctrlKey: true })).toBeNull();
    expect(normalizeShortcutString('alt + h')).toBe('Alt+H');
    expect(toElectronAccelerator('Ctrl+ArrowRight')).toBe('CommandOrControl+Right');
    expect(formatShortcutForDisplay('Alt+ArrowLeft')).toBe('Alt + ←');
  });

  it('matches keyboard events against saved bindings', () => {
    expect(matchesShortcut({ key: 'm', altKey: true }, 'Alt+M')).toBe(true);
    expect(matchesShortcut({ key: 'm', altKey: false }, 'Alt+M')).toBe(false);
    expect(matchesShortcut({ key: 't' }, 'T')).toBe(true);
    expect(matchesShortcut({ key: 'ArrowRight' }, 'ArrowRight')).toBe(true);
  });

  it('detects internal conflicts between different actions', () => {
    const res = detectShortcutConflict(DEFAULT_DESKTOP_SHORTCUTS, 'nextPage', 'ArrowLeft');
    expect(res.conflict).toBe(true);
    expect(res.conflictAction).toBe('prevPage');
    expect(res.reason).toContain('上一页');
  });

  it('allows re-binding an action to its own existing key without false conflict', () => {
    const res = detectShortcutConflict(DEFAULT_DESKTOP_SHORTCUTS, 'stealthToggle', 'alt+m');
    expect(res.conflict).toBe(false);
  });

  it('rejects system-reserved combinations and single-letter global boss keys', () => {
    const reserved = detectShortcutConflict(DEFAULT_DESKTOP_SHORTCUTS, 'bossKey', 'Alt+F4');
    expect(reserved.conflict).toBe(true);

    const unsafeBoss = detectShortcutConflict(DEFAULT_DESKTOP_SHORTCUTS, 'bossKey', 'K');
    expect(unsafeBoss.conflict).toBe(true);
    expect(unsafeBoss.reason).toContain('全局老板键');

    const safeFnBoss = detectShortcutConflict(DEFAULT_DESKTOP_SHORTCUTS, 'bossKey', 'F9');
    expect(safeFnBoss.conflict).toBe(false);

    const safeComboBoss = detectShortcutConflict(DEFAULT_DESKTOP_SHORTCUTS, 'bossKey', 'Ctrl+Alt+H');
    expect(safeComboBoss.conflict).toBe(false);
  });
});
