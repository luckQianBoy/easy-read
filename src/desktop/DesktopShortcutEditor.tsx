import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  DESKTOP_SHORTCUT_META,
  type DesktopShortcutAction,
  formatShortcutForDisplay,
  keyboardEventToShortcut,
  useDesktopShortcutsStore,
} from '@/desktop/desktopShortcuts';

export interface DesktopShortcutEditorColors {
  text: string;
  subText: string;
  border: string;
  cardBg: string;
  subCardBg: string;
  accent: string;
  accentSoft: string;
  danger: string;
}

export interface DesktopShortcutEditorProps {
  colors: DesktopShortcutEditorColors;
  compact?: boolean;
  onNotify?: (message: string) => void;
  onRecordingChange?: (recording: boolean) => void;
}

export function DesktopShortcutEditor({
  colors,
  compact = false,
  onNotify,
  onRecordingChange,
}: DesktopShortcutEditorProps) {
  const shortcuts = useDesktopShortcutsStore((s) => s.shortcuts);
  const updateShortcut = useDesktopShortcutsStore((s) => s.updateShortcut);
  const resetShortcuts = useDesktopShortcutsStore((s) => s.resetDefaults);

  const [recordingAction, setRecordingAction] = useState<DesktopShortcutAction | null>(null);
  const [alert, setAlert] = useState<{
    message: string;
    conflictAction?: DesktopShortcutAction;
  } | null>(null);

  useEffect(() => {
    onRecordingChange?.(Boolean(recordingAction));
    return () => {
      onRecordingChange?.(false);
    };
  }, [recordingAction, onRecordingChange]);

  useEffect(() => {
    if (!recordingAction || typeof window === 'undefined') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();

      const combo = keyboardEventToShortcut(e);
      if (!combo) return;

      const targetAction = recordingAction;
      const meta = DESKTOP_SHORTCUT_META.find((m) => m.action === targetAction);

      void (async () => {
        const res = await updateShortcut(targetAction, combo);
        if (!res.ok) {
          const msg = res.error || '快捷键冲突，请更换其他按键';
          setAlert({ message: msg, conflictAction: res.conflictAction });
          onNotify?.(msg);
          return;
        }
        setRecordingAction(null);
        setAlert(null);
        onNotify?.(`已将「${meta?.label ?? targetAction}」设为 ${formatShortcutForDisplay(combo)}`);
      })();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recordingAction, updateShortcut, onNotify]);

  const handleReset = async () => {
    setRecordingAction(null);
    const res = await resetShortcuts();
    if (!res.ok) {
      const msg = res.error || '恢复默认快捷键时检测到冲突';
      setAlert({ message: msg });
      onNotify?.(msg);
      return;
    }
    setAlert(null);
    onNotify?.('已恢复全部默认快捷键');
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Text style={[styles.headerTitle, { color: colors.subText }]}>
          点击按键框直接录制新快捷键（自动测冲突）
        </Text>
        <Pressable
          onPress={() => void handleReset()}
          style={[styles.resetBtn, { backgroundColor: colors.subCardBg, borderColor: colors.border }]}
        >
          <Text style={[styles.resetText, { color: colors.text }]}>恢复默认</Text>
        </Pressable>
      </View>

      {alert && (
        <View
          style={[
            styles.conflictBox,
            { backgroundColor: 'rgba(239,68,68,0.12)', borderColor: colors.danger },
          ]}
        >
          <Ionicons name="warning-outline" size={14} color={colors.danger} />
          <Text style={[styles.conflictText, { color: colors.danger }]}>{alert.message}</Text>
          <Pressable onPress={() => setAlert(null)}>
            <Ionicons name="close" size={14} color={colors.danger} />
          </Pressable>
        </View>
      )}

      <View style={styles.list}>
        {DESKTOP_SHORTCUT_META.map((item, idx) => {
          const isRecording = recordingAction === item.action;
          const isConflict = alert?.conflictAction === item.action;
          return (
            <View
              key={item.action}
              style={[
                styles.row,
                idx > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                isConflict && {
                  backgroundColor: 'rgba(239,68,68,0.09)',
                  borderRadius: 6,
                  paddingHorizontal: 6,
                },
              ]}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                  style={[
                    styles.label,
                    { color: isConflict ? colors.danger : colors.text, fontSize: compact ? 12 : 13 },
                  ]}
                  numberOfLines={1}
                >
                  {item.label}
                  {item.isGlobal ? '（全局）' : ''}
                </Text>
              </View>

              <Pressable
                onPress={() => {
                  setAlert(null);
                  setRecordingAction(isRecording ? null : item.action);
                }}
                style={[
                  styles.kbdBtn,
                  {
                    backgroundColor: isRecording ? colors.accentSoft : colors.subCardBg,
                    borderColor: isRecording
                      ? colors.accent
                      : isConflict
                        ? colors.danger
                        : colors.border,
                    minWidth: compact ? 104 : 136,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.kbdText,
                    { color: isRecording ? colors.accent : colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {isRecording ? '请按键...' : formatShortcutForDisplay(shortcuts[item.action])}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerTitle: { fontSize: 11, flex: 1 },
  resetBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  resetText: { fontSize: 11, fontWeight: '600' },
  conflictBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  conflictText: { flex: 1, fontSize: 11, fontWeight: '600', lineHeight: 16 },
  list: { gap: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 7,
    gap: 8,
  },
  label: { fontWeight: '600' },
  kbdBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    borderWidth: 1,
    alignItems: 'center',
  },
  kbdText: { fontSize: 11, fontWeight: '700', fontFamily: 'Consolas, monospace' },
});
