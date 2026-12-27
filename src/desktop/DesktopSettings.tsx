import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { READER_THEME_LIST } from '@/constants/reader-themes';
import { clearAllChapterCache, getChapterCacheSizeBytes } from '@/db/storage';
import {
  DESKTOP_SHORTCUT_META,
  type DesktopShortcutAction,
  formatShortcutForDisplay,
  keyboardEventToShortcut,
  useDesktopShortcutsStore,
} from '@/desktop/desktopShortcuts';
import type { DesktopPalette } from '@/desktop/desktopTheme';
import { AZURE_VOICE_PRESETS } from '@/engine/azureTtsConfig';
import { synthesizeEdgeSentenceToFile } from '@/engine/edgeTts';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import type { ComicReadMode } from '@/types/models';
import { getDesktopApi } from '@/utils/desktopBridge';

// Keep identical to mobile settings screen audition text & rate
const AUDITION_RATE = 1;
const AUDITION_TEXT = '我走过山时，山不说话。我路过海时，海不说话。小毛驴滴滴答答，倚天剑伴我走天涯。';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const COMIC_MODE_CHOICES: { id: ComicReadMode; label: string; desc: string }[] = [
  { id: 'vertical', label: '条漫无缝', desc: '韩漫 / 长条竖向滚动' },
  { id: 'double_rtl', label: '日漫双页', desc: '右→左双页合页摊开' },
  { id: 'rtl', label: '日漫单页', desc: '右→左单页翻阅' },
  { id: 'horizontal', label: '左→右单页', desc: '美漫 / 国漫从左向右' },
];

const TTS_RATES = [0.8, 1.0, 1.2, 1.5, 1.8, 2.0];

export interface DesktopSettingsProps {
  palette: DesktopPalette;
  isDarkUi: boolean;
  onToggleDarkUi: () => void;
  onNotify: (message: string) => void;
}

export function DesktopSettings({
  palette,
  isDarkUi,
  onToggleDarkUi,
  onNotify,
}: DesktopSettingsProps) {
  const refreshLibrary = useLibraryStore((s) => s.refresh);
  const rules = useLibraryStore((s) => s.rules);
  const toggleRule = useLibraryStore((s) => s.toggleRule);
  const removeRule = useLibraryStore((s) => s.removeRule);
  const theme = useReaderStore((s) => s.theme);
  const setTheme = useReaderStore((s) => s.setTheme);
  const fontSize = useReaderStore((s) => s.fontSize);
  const setFontSize = useReaderStore((s) => s.setFontSize);
  const lineHeight = useReaderStore((s) => s.lineHeight);
  const setLineHeight = useReaderStore((s) => s.setLineHeight);
  const comicReadMode = useReaderStore((s) => s.comicReadMode);
  const setComicReadMode = useReaderStore((s) => s.setComicReadMode);
  const edgeVoice = useReaderStore((s) => s.edgeVoice);
  const setEdgeVoice = useReaderStore((s) => s.setEdgeVoice);
  const ttsRate = useReaderStore((s) => s.ttsRate);
  const setTtsRate = useReaderStore((s) => s.setTtsRate);

  const shortcuts = useDesktopShortcutsStore((s) => s.shortcuts);
  const updateShortcut = useDesktopShortcutsStore((s) => s.updateShortcut);
  const resetShortcuts = useDesktopShortcutsStore((s) => s.resetDefaults);

  const [dataDir, setDataDir] = useState<string>('浏览器本地模式');
  const [changingDir, setChangingDir] = useState(false);
  const [cacheBytes, setCacheBytes] = useState<number>(0);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [auditioning, setAuditioning] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Interactive shortcut recorder state
  const [recordingAction, setRecordingAction] = useState<DesktopShortcutAction | null>(null);
  const [shortcutAlert, setShortcutAlert] = useState<{
    message: string;
    conflictAction?: DesktopShortcutAction;
  } | null>(null);

  useEffect(() => {
    const api = getDesktopApi();
    if (api) {
      void api.getDataDir().then((dir) => setDataDir(dir)).catch(() => undefined);
    }
    void getChapterCacheSizeBytes().then((b) => setCacheBytes(b)).catch(() => undefined);
    return () => {
      try {
        audioRef.current?.pause();
        audioRef.current = null;
      } catch {
        // Ignore cleanup
      }
    };
  }, []);

  // Capture key press while recording a custom shortcut
  useEffect(() => {
    if (!recordingAction || typeof window === 'undefined') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const combo = keyboardEventToShortcut(e);
      if (!combo) return;

      const targetAction = recordingAction;
      const meta = DESKTOP_SHORTCUT_META.find((m) => m.action === targetAction);

      void (async () => {
        const res = await updateShortcut(targetAction, combo);
        if (!res.ok) {
          const msg = res.error || '快捷键冲突，请更换其他按键';
          setShortcutAlert({ message: msg, conflictAction: res.conflictAction });
          onNotify(msg);
          return;
        }
        setRecordingAction(null);
        setShortcutAlert(null);
        onNotify(`已将「${meta?.label ?? targetAction}」设为 ${formatShortcutForDisplay(combo)}`);
      })();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recordingAction, updateShortcut, onNotify]);

  const handleOpenDataDir = async () => {
    const api = getDesktopApi();
    if (!api) {
      onNotify('请在 Windows 便携版桌面端中打开数据目录');
      return;
    }
    await api.openDataDir();
  };

  const handleChooseDataDir = async () => {
    const api = getDesktopApi();
    if (!api) {
      onNotify('请在 Windows 便携版桌面端中更改存储目录');
      return;
    }
    setChangingDir(true);
    try {
      const res = await api.chooseDataDir();
      if (res.canceled) return;
      if (!res.ok) {
        onNotify(res.error || '更改存储位置失败');
        return;
      }
      setDataDir(res.dataDir);
      const nextBytes = await getChapterCacheSizeBytes().catch(() => 0);
      setCacheBytes(nextBytes);
      await refreshLibrary();
      onNotify(
        res.migrated
          ? `存储位置已切换至 ${res.dataDir}（已自动迁移原有书架与缓存）`
          : `存储位置已切换至 ${res.dataDir}`
      );
    } finally {
      setChangingDir(false);
    }
  };

  const handleClearCache = async () => {
    setClearing(true);
    try {
      await clearAllChapterCache();
      setCacheBytes(0);
      setConfirmClear(false);
      onNotify('已清理全部章节缓存');
    } finally {
      setClearing(false);
    }
  };

  const handleAudition = async () => {
    if (auditioning) {
      audioRef.current?.pause();
      audioRef.current = null;
      setAuditioning(false);
      return;
    }
    setAuditioning(true);
    try {
      const uri = await synthesizeEdgeSentenceToFile(
        {
          text: AUDITION_TEXT,
          voice: edgeVoice,
          rate: AUDITION_RATE,
        },
        'high'
      );
      const audio = new Audio(uri);
      audioRef.current = audio;
      audio.onended = () => {
        setAuditioning(false);
        audioRef.current = null;
      };
      audio.onerror = () => {
        setAuditioning(false);
        audioRef.current = null;
        onNotify('音频播放失败');
      };
      await audio.play();
    } catch (e) {
      setAuditioning(false);
      onNotify(`语音试听失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleResetShortcuts = async () => {
    setRecordingAction(null);
    const res = await resetShortcuts();
    if (!res.ok) {
      const msg = res.error || '恢复默认快捷键时检测到冲突';
      setShortcutAlert({ message: msg });
      onNotify(msg);
      return;
    }
    setShortcutAlert(null);
    onNotify('已恢复全部默认快捷键');
  };

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      <View style={[styles.topBar, { borderBottomColor: palette.border }]}>
        <View>
          <Text style={[styles.title, { color: palette.text }]}>设置与存储</Text>
          <Text style={[styles.subtitle, { color: palette.subText }]}>
            Windows 桌面版独立配置 · 优先非 C 盘存储 · 快捷键支持自定义与冲突检测
          </Text>
        </View>
        <Pressable
          onPress={onToggleDarkUi}
          style={[styles.btn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
        >
          <Ionicons name={isDarkUi ? 'sunny-outline' : 'moon-outline'} size={15} color={palette.text} />
          <Text style={[styles.btnText, { color: palette.text }]}>
            {isDarkUi ? '切换浅色外观' : '切换深色外观'}
          </Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator>
        {/* Portable Storage Card */}
        <View style={[styles.card, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
          <View style={styles.cardTitleRow}>
            <Ionicons name="folder-open-outline" size={18} color={palette.accent} />
            <Text style={[styles.cardTitle, { color: palette.text }]}>数据存储位置（默认优先非 C 盘）</Text>
          </View>
          <Text style={[styles.cardDesc, { color: palette.subText }]}>
            首次启动会自动避开 C 盘并选择可用数据盘（如 D:\EasyRead-Data 或程序所在非 C 盘目录）。更改位置时会自动迁移已有书架、进度与缓存文件。
          </Text>
          <View style={[styles.pathBox, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}>
            <Text style={[styles.pathText, { color: palette.text }]} selectable>
              {dataDir}
            </Text>
            <View style={styles.pathActions}>
              <Pressable
                disabled={changingDir}
                onPress={() => void handleChooseDataDir()}
                style={[styles.btn, { backgroundColor: palette.cardBg, borderColor: palette.border }]}
              >
                {changingDir ? (
                  <ActivityIndicator size="small" color={palette.accent} />
                ) : (
                  <Ionicons name="swap-horizontal-outline" size={14} color={palette.accent} />
                )}
                <Text style={[styles.btnText, { color: palette.text }]}>更改位置</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleOpenDataDir()}
                style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
              >
                <Ionicons name="open-outline" size={14} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>打开目录</Text>
              </Pressable>
            </View>
          </View>

          <View style={[styles.divider, { backgroundColor: palette.border }]} />

          <View style={styles.rowBetween}>
            <View>
              <Text style={[styles.rowLabel, { color: palette.text }]}>章节正文缓存</Text>
              <Text style={[styles.rowSub, { color: palette.subText }]}>
                当前占用 {formatBytes(cacheBytes)} · 清理后不影响书架记录与阅读进度
              </Text>
            </View>
            <Pressable
              onPress={() => setConfirmClear(true)}
              style={[styles.btn, { backgroundColor: 'rgba(239,68,68,0.12)', borderColor: palette.danger }]}
            >
              <Ionicons name="trash-outline" size={14} color={palette.danger} />
              <Text style={[styles.btnText, { color: palette.danger }]}>清理缓存</Text>
            </Pressable>
          </View>
        </View>

        {/* Customizable Shortcuts Card */}
        <View style={[styles.card, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
          <View style={styles.rowBetween}>
            <View style={styles.cardTitleRow}>
              <Ionicons name="keypad-outline" size={18} color={palette.accent} />
              <Text style={[styles.cardTitle, { color: palette.text }]}>自定义快捷键与冲突检测</Text>
            </View>
            <Pressable
              onPress={() => void handleResetShortcuts()}
              style={[styles.btn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
            >
              <Ionicons name="refresh-outline" size={14} color={palette.text} />
              <Text style={[styles.btnText, { color: palette.text }]}>恢复默认</Text>
            </Pressable>
          </View>

          <Text style={[styles.cardDesc, { color: palette.subText }]}>
            点击右侧按键框后直接按下你想绑定的新按键或组合键。系统会自动检测应用内冲突、系统保留键以及 Windows 全局快捷键占用冲突。
          </Text>

          {shortcutAlert && (
            <View
              style={[
                styles.conflictBanner,
                { backgroundColor: 'rgba(239,68,68,0.12)', borderColor: palette.danger },
              ]}
            >
              <Ionicons name="warning-outline" size={16} color={palette.danger} />
              <Text style={[styles.conflictText, { color: palette.danger }]}>
                {shortcutAlert.message}
              </Text>
              <Pressable onPress={() => setShortcutAlert(null)}>
                <Ionicons name="close" size={15} color={palette.danger} />
              </Pressable>
            </View>
          )}

          <View style={styles.shortcutGrid}>
            {DESKTOP_SHORTCUT_META.map((item, idx) => {
              const isRecording = recordingAction === item.action;
              const isConflictingTarget = shortcutAlert?.conflictAction === item.action;
              const currentCombo = shortcuts[item.action];
              return (
                <View
                  key={item.action}
                  style={[
                    styles.shortcutRow,
                    idx > 0 && { borderTopWidth: 1, borderTopColor: palette.border },
                    isConflictingTarget && {
                      backgroundColor: 'rgba(239,68,68,0.08)',
                      borderRadius: 8,
                      paddingHorizontal: 8,
                    },
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={styles.shortcutTitleLine}>
                      <Text style={[styles.rowLabel, { color: palette.text }]}>{item.label}</Text>
                      {item.isGlobal && (
                        <View style={[styles.globalTag, { backgroundColor: palette.accentSoft }]}>
                          <Text style={{ color: palette.accent, fontSize: 10, fontWeight: '700' }}>
                            Windows 全局
                          </Text>
                        </View>
                      )}
                      {isConflictingTarget && (
                        <Text style={{ color: palette.danger, fontSize: 11, fontWeight: '700' }}>
                          ← 当前冲突项
                        </Text>
                      )}
                    </View>
                    <Text style={[styles.shortcutDesc, { color: palette.subText }]}>{item.desc}</Text>
                  </View>

                  <View style={styles.shortcutControlRow}>
                    <Pressable
                      onPress={() => {
                        setShortcutAlert(null);
                        setRecordingAction(isRecording ? null : item.action);
                      }}
                      style={[
                        styles.kbdBtn,
                        {
                          backgroundColor: isRecording ? palette.accentSoft : palette.subCardBg,
                          borderColor: isRecording
                            ? palette.accent
                            : isConflictingTarget
                              ? palette.danger
                              : palette.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.kbdText,
                          { color: isRecording ? palette.accent : palette.text },
                        ]}
                      >
                        {isRecording ? '请按下新快捷键...' : formatShortcutForDisplay(currentCombo)}
                      </Text>
                    </Pressable>
                    {isRecording && (
                      <Pressable
                        onPress={() => setRecordingAction(null)}
                        style={[styles.cancelRecBtn, { backgroundColor: palette.subCardBg }]}
                      >
                        <Text style={{ color: palette.subText, fontSize: 11, fontWeight: '600' }}>
                          取消
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
        </View>

        {/* Reader Preferences */}
        <View style={[styles.card, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
          <View style={styles.cardTitleRow}>
            <Ionicons name="book-outline" size={18} color={palette.accent} />
            <Text style={[styles.cardTitle, { color: palette.text }]}>小说与漫画默认排版</Text>
          </View>

          <Text style={[styles.sectionLabel, { color: palette.subText }]}>默认阅读纸张主题</Text>
          <View style={styles.themeRow}>
            {READER_THEME_LIST.map((t) => {
              const active = theme === t.id;
              return (
                <Pressable
                  key={t.id}
                  onPress={() => setTheme(t.id)}
                  style={[
                    styles.themeChip,
                    {
                      backgroundColor: t.background,
                      borderColor: active ? palette.accent : palette.border,
                      borderWidth: active ? 2 : 1,
                    },
                  ]}
                >
                  <Text style={{ color: t.text, fontSize: 13, fontWeight: '700' }}>{t.label}</Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.rowBetween}>
            <View>
              <Text style={[styles.rowLabel, { color: palette.text }]}>默认字号：{fontSize}px</Text>
              <Text style={[styles.rowSub, { color: palette.subText }]}>阅读页内可随时实时微调</Text>
            </View>
            <View style={styles.stepperRow}>
              <Pressable
                onPress={() => setFontSize(fontSize - 1)}
                style={[styles.stepBtn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.stepBtnText, { color: palette.text }]}>A-</Text>
              </Pressable>
              <Pressable
                onPress={() => setFontSize(fontSize + 1)}
                style={[styles.stepBtn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.stepBtnText, { color: palette.text }]}>A+</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.rowBetween}>
            <View>
              <Text style={[styles.rowLabel, { color: palette.text }]}>行距倍数：{lineHeight.toFixed(2)}x</Text>
            </View>
            <View style={styles.stepperRow}>
              <Pressable
                onPress={() => setLineHeight(lineHeight - 0.1)}
                style={[styles.stepBtn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.stepBtnText, { color: palette.text }]}>更紧凑</Text>
              </Pressable>
              <Pressable
                onPress={() => setLineHeight(lineHeight + 0.1)}
                style={[styles.stepBtn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.stepBtnText, { color: palette.text }]}>更舒展</Text>
              </Pressable>
            </View>
          </View>

          <Text style={[styles.sectionLabel, { color: palette.subText, marginTop: 4 }]}>默认漫画阅读模式</Text>
          <View style={styles.comicModeGrid}>
            {COMIC_MODE_CHOICES.map((c) => {
              const active = comicReadMode === c.id;
              return (
                <Pressable
                  key={c.id}
                  onPress={() => setComicReadMode(c.id)}
                  style={[
                    styles.comicChoice,
                    {
                      backgroundColor: active ? palette.accentSoft : palette.subCardBg,
                      borderColor: active ? palette.accent : palette.border,
                    },
                  ]}
                >
                  <Text style={[styles.comicChoiceTitle, { color: active ? palette.accent : palette.text }]}>
                    {c.label}
                  </Text>
                  <Text style={[styles.comicChoiceDesc, { color: palette.subText }]}>{c.desc}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Edge TTS Card */}
        <View style={[styles.card, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
          <View style={styles.rowBetween}>
            <View style={styles.cardTitleRow}>
              <Ionicons name="headset-outline" size={18} color={palette.accent} />
              <Text style={[styles.cardTitle, { color: palette.text }]}>Edge 免费 AI 情感听书</Text>
            </View>
            <Pressable
              onPress={() => void handleAudition()}
              style={[styles.primaryBtn, { backgroundColor: auditioning ? palette.danger : palette.accent }]}
            >
              {auditioning ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Ionicons name="volume-high-outline" size={14} color="#FFFFFF" />
              )}
              <Text style={styles.primaryBtnText}>{auditioning ? '停止试听' : '试听当前音色'}</Text>
            </Pressable>
          </View>

          <Text style={[styles.sectionLabel, { color: palette.subText }]}>默认音色</Text>
          <View style={styles.voiceGrid}>
            {AZURE_VOICE_PRESETS.map((v) => {
              const active = edgeVoice === v.id;
              return (
                <Pressable
                  key={v.id}
                  onPress={() => setEdgeVoice(v.id)}
                  style={[
                    styles.voiceChip,
                    {
                      backgroundColor: active ? palette.accentSoft : palette.subCardBg,
                      borderColor: active ? palette.accent : palette.border,
                    },
                  ]}
                >
                  <Text style={[styles.voiceLabel, { color: active ? palette.accent : palette.text }]}>
                    {v.label}
                  </Text>
                  <Text style={[styles.voiceDesc, { color: palette.subText }]} numberOfLines={1}>
                    {v.desc}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.sectionLabel, { color: palette.subText }]}>朗读语速</Text>
          <View style={styles.rateRow}>
            {TTS_RATES.map((r) => {
              const active = Math.abs(ttsRate - r) < 0.05;
              return (
                <Pressable
                  key={r}
                  onPress={() => setTtsRate(r)}
                  style={[
                    styles.rateBtn,
                    {
                      backgroundColor: active ? palette.accentSoft : palette.subCardBg,
                      borderColor: active ? palette.accent : palette.border,
                    },
                  ]}
                >
                  <Text style={{ color: active ? palette.accent : palette.text, fontSize: 13, fontWeight: '600' }}>
                    {r.toFixed(1)}x
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Smart Purify Rules Management Card */}
        <View style={[styles.card, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
          <View style={styles.cardTitleRow}>
            <Ionicons name="sparkles-outline" size={18} color={palette.accent} />
            <Text style={[styles.cardTitle, { color: palette.text }]}>
              正文净化与智能屏蔽规则 ({rules.length})
            </Text>
          </View>
          <Text style={[styles.cardDesc, { color: palette.subText }]}>
            阅读小说时，右键或长按任意垃圾段落即可自动生成屏蔽规则（无需手写正则）。如果误屏蔽了正文，在这里随时关闭或删除即可立刻恢复原文。
          </Text>

          <View style={styles.ruleList}>
            {rules.map((rule, idx) => (
              <View
                key={rule.id}
                style={[
                  styles.ruleRow,
                  idx > 0 && { borderTopWidth: 1, borderTopColor: palette.border },
                ]}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={styles.shortcutTitleLine}>
                    <Text style={[styles.rowLabel, { color: palette.text }]} numberOfLines={1}>
                      {rule.name}
                    </Text>
                    <View style={[styles.globalTag, { backgroundColor: palette.subCardBg }]}>
                      <Text style={{ color: palette.subText, fontSize: 10, fontWeight: '600' }}>
                        {rule.scope === 'global' ? '全部书籍' : '单书'}
                      </Text>
                    </View>
                    {rule.isRegex && (
                      <View style={[styles.globalTag, { backgroundColor: palette.accentSoft }]}>
                        <Text style={{ color: palette.accent, fontSize: 10, fontWeight: '700' }}>
                          正则
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text
                    style={{
                      color: palette.subText,
                      fontSize: 11,
                      fontFamily: 'Consolas, monospace',
                    }}
                    numberOfLines={1}
                  >
                    {rule.pattern}
                  </Text>
                </View>

                <Switch
                  value={rule.enabled}
                  onValueChange={() => void toggleRule(rule.id)}
                  trackColor={{ false: palette.border, true: palette.accent }}
                  thumbColor="#FFFFFF"
                />

                {!rule.id.startsWith('rule-clean-') && !rule.id.startsWith('rule-compact-') && (
                  <Pressable
                    onPress={async () => {
                      await removeRule(rule.id);
                      onNotify(`已删除规则「${rule.name}」`);
                    }}
                    style={{ padding: 6 }}
                  >
                    <Ionicons name="trash-outline" size={15} color={palette.danger} />
                  </Pressable>
                )}
              </View>
            ))}
          </View>
        </View>
      </ScrollView>

      {/* Confirm Clear Cache Modal */}
      <Modal
        visible={confirmClear}
        transparent
        animationType="fade"
        onRequestClose={() => setConfirmClear(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setConfirmClear(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[styles.confirmCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}
          >
            <Text style={[styles.cardTitle, { color: palette.text }]}>清理全部章节缓存</Text>
            <Text style={[styles.cardDesc, { color: palette.subText, marginTop: 8 }]}>
              将释放约 {formatBytes(cacheBytes)} 的本地章节正文文件。书架收藏与阅读进度会完整保留，下次打开在线章节时将自动重新拉取。
            </Text>
            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => setConfirmClear(false)}
                style={[styles.btn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.btnText, { color: palette.text }]}>取消</Text>
              </Pressable>
              <Pressable
                disabled={clearing}
                onPress={() => void handleClearCache()}
                style={[styles.primaryBtn, { backgroundColor: palette.danger }]}
              >
                <Text style={styles.primaryBtnText}>{clearing ? '清理中...' : '确认清理'}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 28,
    paddingVertical: 18,
    borderBottomWidth: 1,
  },
  title: { fontSize: 22, fontWeight: '700' },
  subtitle: { fontSize: 12, marginTop: 3 },
  scrollContent: {
    padding: 28,
    gap: 18,
    maxWidth: 880,
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 20,
    gap: 14,
  },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { fontSize: 15, fontWeight: '700' },
  cardDesc: { fontSize: 13, lineHeight: 20 },
  pathBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexWrap: 'wrap',
  },
  pathText: { flex: 1, minWidth: 220, fontSize: 12, fontFamily: 'Consolas, monospace' },
  pathActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  divider: { height: 1 },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowLabel: { fontSize: 14, fontWeight: '600' },
  rowSub: { fontSize: 12, marginTop: 2 },
  sectionLabel: { fontSize: 12, fontWeight: '600' },
  conflictBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  conflictText: { flex: 1, fontSize: 12, fontWeight: '600', lineHeight: 18 },
  shortcutGrid: { gap: 2 },
  shortcutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
    paddingVertical: 10,
  },
  shortcutTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  globalTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5 },
  shortcutDesc: { fontSize: 12 },
  shortcutControlRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kbdBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    minWidth: 148,
    alignItems: 'center',
  },
  kbdText: { fontSize: 12, fontWeight: '700', fontFamily: 'Consolas, monospace' },
  cancelRecBtn: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7 },
  themeRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  themeChip: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
    minWidth: 96,
    alignItems: 'center',
  },
  stepperRow: { flexDirection: 'row', gap: 8 },
  stepBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  stepBtnText: { fontSize: 13, fontWeight: '600' },
  comicModeGrid: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  comicChoice: {
    flex: 1,
    minWidth: 160,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  comicChoiceTitle: { fontSize: 13, fontWeight: '700' },
  comicChoiceDesc: { fontSize: 11 },
  voiceGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  voiceChip: {
    width: '23%',
    minWidth: 165,
    borderWidth: 1,
    borderRadius: 10,
    padding: 11,
    gap: 3,
  },
  voiceLabel: { fontSize: 13, fontWeight: '700' },
  voiceDesc: { fontSize: 11 },
  rateRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  rateBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  ruleList: { gap: 2 },
  ruleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
  },
  btnText: { fontSize: 13, fontWeight: '600' },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 9,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  confirmCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 14,
    borderWidth: 1,
    padding: 22,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 18,
  },
});
