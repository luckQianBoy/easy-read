import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PAGE_TURN_MODES } from '@/constants/reader-themes';
import { clearAllOnlineBooksCache, getOnlineCacheStats } from '@/db/database';
import { getChapterCacheSizeBytes } from '@/db/storage';
import { playAzureSampleAudition, stopAzureAudition } from '@/engine/azureTts';
import {
  AZURE_REGION_PRESETS,
  AZURE_STYLE_LABELS,
  AZURE_VOICE_PRESETS,
  getAzureVoicePreset,
  resolveSupportedStyle,
} from '@/engine/azureTtsConfig';
import { cancelAllBookCacheTasks } from '@/engine/chapterCacheManager';
import { playEdgeSampleAudition, stopEdgeAudition } from '@/engine/edgeTts';
import {
  isUsableSystemVoiceId,
  loadUsableChineseSystemVoices,
  type SystemVoiceOption,
} from '@/engine/systemVoices';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';

const AUDITION_RATE = 1;
const AUDITION_TEXT = '我走过山时，山不说话。我路过海时，海不说话。小毛驴滴滴答答，倚天剑伴我走天涯。';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SettingsScreen() {
  const isDark = useColorScheme() === 'dark';
  const rules = useLibraryStore((s) => s.rules);
  const toggleRule = useLibraryStore((s) => s.toggleRule);
  const addRule = useLibraryStore((s) => s.addRule);
  const removeRule = useLibraryStore((s) => s.removeRule);
  const pageTurnMode = useReaderStore((s) => s.pageTurnMode);
  const setPageTurnMode = useReaderStore((s) => s.setPageTurnMode);
  const hideShelfCovers = useReaderStore((s) => s.hideShelfCovers);
  const setHideShelfCovers = useReaderStore((s) => s.setHideShelfCovers);
  const ttsEngine = useReaderStore((s) => s.ttsEngine);
  const setTtsEngine = useReaderStore((s) => s.setTtsEngine);
  const ttsSystemVoice = useReaderStore((s) => s.ttsSystemVoice);
  const setTtsSystemVoice = useReaderStore((s) => s.setTtsSystemVoice);
  const edgeVoice = useReaderStore((s) => s.edgeVoice);
  const setEdgeVoice = useReaderStore((s) => s.setEdgeVoice);
  const azureSpeechKey = useReaderStore((s) => s.azureSpeechKey);
  const azureSpeechRegion = useReaderStore((s) => s.azureSpeechRegion);
  const azureVoice = useReaderStore((s) => s.azureVoice);
  const azureStyle = useReaderStore((s) => s.azureStyle);
  const setAzureConfig = useReaderStore((s) => s.setAzureConfig);

  const [cacheBytes, setCacheBytes] = useState(0);
  const [onlineCacheBytes, setOnlineCacheBytes] = useState(0);
  const [onlineCachedChapters, setOnlineCachedChapters] = useState(0);
  const [clearingCache, setClearingCache] = useState(false);
  const [keyDraft, setKeyDraft] = useState(azureSpeechKey);
  const [regionDraft, setRegionDraft] = useState(azureSpeechRegion || 'eastasia');
  const [showKey, setShowKey] = useState(false);
  const [testingAzure, setTestingAzure] = useState(false);
  const [testingEdge, setTestingEdge] = useState(false);
  const [testingSystem, setTestingSystem] = useState(false);
  const auditionSeqRef = useRef(0);
  const [systemVoices, setSystemVoices] = useState<SystemVoiceOption[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleReplacement, setRuleReplacement] = useState('');

  const refreshCacheStats = useCallback(async () => {
    const [totalBytes, onlineStats] = await Promise.all([
      getChapterCacheSizeBytes(),
      getOnlineCacheStats(),
    ]);
    setCacheBytes(totalBytes);
    setOnlineCacheBytes(onlineStats.bytes);
    setOnlineCachedChapters(onlineStats.cachedChapters);
  }, []);

  const stopAllAuditions = useCallback(() => {
    auditionSeqRef.current += 1;
    stopEdgeAudition();
    stopAzureAudition();
    void Speech.stop();
    setTestingEdge(false);
    setTestingAzure(false);
    setTestingSystem(false);
  }, []);

  useEffect(() => {
    let active = true;
    void loadUsableChineseSystemVoices().then((zh) => {
      if (!active) return;
      setSystemVoices(zh);
    });
    return () => {
      active = false;
      stopAllAuditions();
    };
  }, [stopAllAuditions]);

  useFocusEffect(
    useCallback(() => {
      void refreshCacheStats();
      setKeyDraft(azureSpeechKey);
      setRegionDraft(azureSpeechRegion || 'eastasia');
      return () => {
        stopAllAuditions();
      };
    }, [refreshCacheStats, azureSpeechKey, azureSpeechRegion, stopAllAuditions])
  );

  const activeAzurePreset = getAzureVoicePreset(azureVoice);
  const activeEdgePreset = getAzureVoicePreset(edgeVoice);
  const activeAzureStyle = resolveSupportedStyle(azureVoice, azureStyle);
  const activeSystemVoiceId = isUsableSystemVoiceId(ttsSystemVoice) ? ttsSystemVoice : '';

  const handleTestEdgeVoice = async (overrideVoice?: string) => {
    const targetVoice = overrideVoice ?? edgeVoice;
    if (!overrideVoice && testingEdge) {
      stopAllAuditions();
      return;
    }
    stopAllAuditions();
    const seq = ++auditionSeqRef.current;
    setTestingEdge(true);
    try {
      await playEdgeSampleAudition({
        voice: targetVoice,
        rate: AUDITION_RATE,
        text: AUDITION_TEXT,
      });
    } catch (err) {
      if (auditionSeqRef.current === seq) {
        Alert.alert('试听失败', err instanceof Error ? err.message : '无法连接微软 Edge 语音服务');
      }
    } finally {
      if (auditionSeqRef.current === seq) {
        setTestingEdge(false);
      }
    }
  };

  const handleTestSystemVoice = async (overrideVoiceId?: string) => {
    if (overrideVoiceId === undefined && testingSystem) {
      stopAllAuditions();
      return;
    }
    stopAllAuditions();
    const seq = ++auditionSeqRef.current;
    setTestingSystem(true);
    const chosen = overrideVoiceId !== undefined ? overrideVoiceId : activeSystemVoiceId;
    const safeVoice = isUsableSystemVoiceId(chosen) ? chosen : undefined;
    Speech.speak(AUDITION_TEXT, {
      language: 'zh-CN',
      ...(safeVoice ? { voice: safeVoice } : {}),
      rate: AUDITION_RATE,
      onDone: () => {
        if (auditionSeqRef.current === seq) setTestingSystem(false);
      },
      onStopped: () => {
        if (auditionSeqRef.current === seq) setTestingSystem(false);
      },
      onError: () => {
        if (auditionSeqRef.current === seq) setTestingSystem(false);
      },
    });
  };

  const handleSaveAzureSettings = () => {
    const cleanKey = keyDraft.trim();
    const cleanRegion = regionDraft.trim().toLowerCase() || 'eastasia';
    setAzureConfig({
      azureSpeechKey: cleanKey,
      azureSpeechRegion: cleanRegion,
    });
    if (cleanKey) {
      setTtsEngine('azure');
      Alert.alert(
        '已保存',
        `Azure 情感语音已启用（区域：${cleanRegion}，音色：${activeAzurePreset.label}）。`
      );
    } else {
      setTtsEngine('system');
      Alert.alert('已清空密钥', '已切回系统离线听书引擎。');
    }
  };

  const handleTestAzureAudition = async () => {
    if (testingAzure) {
      stopAllAuditions();
      return;
    }
    const cleanKey = keyDraft.trim();
    const cleanRegion = regionDraft.trim().toLowerCase() || 'eastasia';
    if (!cleanKey) {
      Alert.alert('请先填写密钥', 'Azure 情感语音需要先填入 KEY 1 才能向微软请求试听（不保存也能先试听）。');
      return;
    }
    stopAllAuditions();
    const seq = ++auditionSeqRef.current;
    setTestingAzure(true);
    try {
      await playAzureSampleAudition({
        key: cleanKey,
        region: cleanRegion,
        voice: azureVoice,
        style: activeAzureStyle,
        rate: AUDITION_RATE,
        text: AUDITION_TEXT,
      });
    } catch (err) {
      if (auditionSeqRef.current === seq) {
        Alert.alert('试听失败', err instanceof Error ? err.message : '无法连接 Azure 语音服务');
      }
    } finally {
      if (auditionSeqRef.current === seq) {
        setTestingAzure(false);
      }
    }
  };

  const handleClearOnlineCache = () => {
    if (clearingCache) return;
    if (onlineCachedChapters === 0 && onlineCacheBytes === 0) {
      Alert.alert('提示', '当前没有可清理的在线书籍缓存。');
      return;
    }
    Alert.alert(
      '清空在线书籍缓存',
      `将清理 ${onlineCachedChapters} 章在线缓存（约 ${formatBytes(onlineCacheBytes)}）。不会删除书架记录、阅读进度或本地导入的 TXT 书籍。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确认清空',
          style: 'destructive',
          onPress: () => {
            setClearingCache(true);
            cancelAllBookCacheTasks();
            void clearAllOnlineBooksCache()
              .then(() => refreshCacheStats())
              .finally(() => setClearingCache(false));
          },
        },
      ]
    );
  };

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';
  const dividerColor = isDark ? '#2C2C2E' : '#F2F2F7';
  const inputBg = isDark ? '#2C2C2E' : '#F2F2F7';

  const handleSaveRule = async () => {
    if (!ruleName.trim() || !rulePattern.trim()) {
      Alert.alert('提示', '请填写规则名称与匹配正则');
      return;
    }
    try {
      // Validate regex syntax upfront
      new RegExp(rulePattern.trim(), 'gm');
    } catch {
      Alert.alert('正则语法有误', '请检查正则表达式格式');
      return;
    }

    await addRule({
      id: `rule_${Date.now()}`,
      name: ruleName.trim(),
      pattern: rulePattern.trim(),
      replacement: ruleReplacement,
      isRegex: true,
      enabled: true,
      scope: 'global',
    });

    setRuleName('');
    setRulePattern('');
    setRuleReplacement('');
    setModalOpen(false);
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <Text style={[styles.title, { color: textColor }]}>设置与净化</Text>

        {/* Diana Study Statistics Entry */}
        <Pressable
          onPress={() => router.push('/stats')}
          style={[
            styles.card,
            {
              backgroundColor: cardBg,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 4,
            },
          ]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
            <View
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                backgroundColor: 'rgba(124,58,237,0.14)',
                alignItems: 'center',
                justifyContent: 'center',
              }}>
              <Ionicons name="sparkles" size={18} color="#7C3AED" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: textColor, fontSize: 14, fontWeight: '700' }}>
                魔法研习记录
              </Text>
              <Text style={{ color: subTextColor, fontSize: 11, marginTop: 2 }}>
                查看今日 / 近 7 天看书与听书时长、连续打卡与戴安娜评语
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={subTextColor} />
        </Pressable>

        {/* Shelf & Privacy */}
        <Text style={[styles.sectionHeader, { color: subTextColor }]}>书架与隐私</Text>
        <View style={[styles.card, { backgroundColor: cardBg, paddingVertical: 4 }]}>
          <View style={styles.ruleRow}>
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[styles.infoLabel, { color: textColor, fontWeight: '600' }]}>
                隐藏书架与历史封面
              </Text>
              <Text style={[styles.cacheSub, { color: subTextColor }]}>
                书架与阅读历史不加载封面图，书名改为小字精简排版
              </Text>
            </View>
            <Switch
              value={hideShelfCovers}
              onValueChange={setHideShelfCovers}
              trackColor={{ false: isDark ? '#3A3A3C' : '#E5E5EA', true: '#34C759' }}
            />
          </View>
        </View>

        {/* Default Page Turn Mode */}
        <Text style={[styles.sectionHeader, { color: subTextColor }]}>默认翻页方式</Text>
        <View style={[styles.card, { backgroundColor: cardBg }]}>
          <View style={styles.modeGrid}>
            {PAGE_TURN_MODES.map((m) => {
              const active = pageTurnMode === m.id;
              return (
                <Pressable
                  key={m.id}
                  onPress={() => setPageTurnMode(m.id)}
                  style={[
                    styles.modePill,
                    {
                      backgroundColor: active ? '#007AFF' : inputBg,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.modePillText,
                      { color: active ? '#FFFFFF' : textColor },
                    ]}>
                    {m.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[styles.modeDesc, { color: subTextColor }]}>
            {PAGE_TURN_MODES.find((m) => m.id === pageTurnMode)?.description}
          </Text>
        </View>

        {/* Emotional TTS Engine (Azure Speech + System Offline) */}
        <Text style={[styles.sectionHeader, { color: subTextColor }]}>听书语音引擎</Text>
        <View style={[styles.card, { backgroundColor: cardBg, gap: 12 }]}>
          <View style={styles.engineToggleRow}>
            {(
              [
                { id: 'edge', label: 'Edge 免费情感' },
                { id: 'system', label: '系统离线' },
                { id: 'azure', label: 'Azure 官方' },
              ] as const
            ).map((opt) => {
              const active = ttsEngine === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    stopAllAuditions();
                    setTtsEngine(opt.id);
                  }}
                  style={[
                    styles.engineToggleBtn,
                    { backgroundColor: active ? '#007AFF' : inputBg },
                  ]}>
                  <Text
                    style={{
                      color: active ? '#FFFFFF' : textColor,
                      fontSize: 12,
                      fontWeight: '600',
                    }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {ttsEngine === 'edge' ? (
            <>
              <Text style={[styles.helperHint, { color: subTextColor }]}>
                免注册、免绑卡、免密钥，免费使用微软晓晓/云希/云健神经网络有声书音色（内置下 2 句预缓冲）；断网或网络波动时自动无缝回退系统离线语音。
              </Text>
              <View style={{ gap: 6 }}>
                <Text style={[styles.fieldLabel, { color: subTextColor }]}>
                  选择情感音色 · {activeEdgePreset.desc}
                </Text>
                <View style={styles.modeGrid}>
                  {AZURE_VOICE_PRESETS.map((v) => {
                    const active = edgeVoice === v.id;
                    return (
                      <Pressable
                        key={v.id}
                        onPress={() => {
                          setEdgeVoice(v.id);
                          if (testingEdge) {
                            void handleTestEdgeVoice(v.id);
                          } else {
                            stopAllAuditions();
                          }
                        }}
                        style={[
                          styles.chipBtn,
                          { backgroundColor: active ? '#007AFF' : inputBg },
                        ]}>
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : textColor,
                            fontSize: 12,
                            fontWeight: '600',
                          }}>
                          {v.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <Pressable
                onPress={() => void handleTestEdgeVoice()}
                style={[
                  styles.azurePrimaryBtn,
                  { flex: 0, backgroundColor: testingEdge ? '#FF3B30' : '#007AFF' },
                ]}>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>
                  {testingEdge ? '停止试听' : `试听「${activeEdgePreset.label}」`}
                </Text>
              </Pressable>
            </>
          ) : ttsEngine === 'system' ? (
            <>
              <Text style={[styles.helperHint, { color: subTextColor }]}>
                完全免费、无需 Key、纯离线可用。建议在 iPhone「设置 → 辅助功能 → 朗读内容 → 声音 → 中文」免费下载增强版语音，自然度会明显提升。
              </Text>
              {systemVoices.length > 0 && (
                <View style={{ gap: 6 }}>
                  <Text style={[styles.fieldLabel, { color: subTextColor }]}>
                    本机中文发音人（点击切换）
                  </Text>
                  <View style={styles.modeGrid}>
                    {systemVoices.slice(0, 12).map((v) => {
                      const active = activeSystemVoiceId === v.identifier;
                      return (
                        <Pressable
                          key={v.identifier}
                          onPress={() => {
                            setTtsSystemVoice(v.identifier);
                            if (testingSystem) {
                              void handleTestSystemVoice(v.identifier);
                            } else {
                              stopAllAuditions();
                            }
                          }}
                          style={[
                            styles.chipBtn,
                            { backgroundColor: active ? '#007AFF' : inputBg },
                          ]}>
                          <Text
                            style={{
                              color: active ? '#FFFFFF' : textColor,
                              fontSize: 12,
                              fontWeight: '600',
                            }}>
                            {v.name}
                            {v.isEnhanced ? ' · 增强' : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}
              <Pressable
                onPress={() => void handleTestSystemVoice()}
                style={[styles.azurePrimaryBtn, { flex: 0 }]}>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>
                  {testingSystem ? '停止试听' : '试听当前系统发音'}
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={[styles.helperHint, { color: subTextColor }]}>
                微软 Azure 语音服务免费层（Free F0）每月送 50 万字符。填入 KEY 1 与区域即可使用晓晓/云希/云健有声书音色（不保存也可先点试听）；断网时自动回退系统离线语音。
              </Text>

              <View style={{ gap: 6 }}>
                <Text style={[styles.fieldLabel, { color: subTextColor }]}>区域（Region）</Text>
                <View style={styles.modeGrid}>
                  {AZURE_REGION_PRESETS.map((r) => {
                    const active = regionDraft.trim().toLowerCase() === r.id;
                    return (
                      <Pressable
                        key={r.id}
                        onPress={() => {
                          setRegionDraft(r.id);
                          setAzureConfig({ azureSpeechRegion: r.id });
                        }}
                        style={[
                          styles.chipBtn,
                          { backgroundColor: active ? '#007AFF' : inputBg },
                        ]}>
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : textColor,
                            fontSize: 12,
                            fontWeight: '600',
                          }}>
                          {r.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TextInput
                  value={regionDraft}
                  onChangeText={setRegionDraft}
                  placeholder="自定义区域代码，如 eastasia / japaneast"
                  placeholderTextColor={subTextColor}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { backgroundColor: inputBg, color: textColor }]}
                />
              </View>

              <View style={{ gap: 6 }}>
                <Text style={[styles.fieldLabel, { color: subTextColor }]}>密钥（KEY 1）</Text>
                <View style={[styles.secretRow, { backgroundColor: inputBg }]}>
                  <TextInput
                    value={keyDraft}
                    onChangeText={setKeyDraft}
                    placeholder="粘贴 Azure Speech KEY 1"
                    placeholderTextColor={subTextColor}
                    secureTextEntry={!showKey}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.secretInput, { color: textColor }]}
                  />
                  <Pressable onPress={() => setShowKey((v) => !v)} hitSlop={8}>
                    <Ionicons
                      name={showKey ? 'eye-off-outline' : 'eye-outline'}
                      size={18}
                      color={subTextColor}
                    />
                  </Pressable>
                </View>
              </View>

              <View style={{ gap: 6 }}>
                <Text style={[styles.fieldLabel, { color: subTextColor }]}>
                  情感音色 · {activeAzurePreset.desc}
                </Text>
                <View style={styles.modeGrid}>
                  {AZURE_VOICE_PRESETS.map((v) => {
                    const active = azureVoice === v.id;
                    return (
                      <Pressable
                        key={v.id}
                        onPress={() => {
                          stopAllAuditions();
                          const nextStyle = resolveSupportedStyle(v.id, azureStyle);
                          setAzureConfig({ azureVoice: v.id, azureStyle: nextStyle });
                        }}
                        style={[
                          styles.chipBtn,
                          { backgroundColor: active ? '#007AFF' : inputBg },
                        ]}>
                        <Text
                          style={{
                            color: active ? '#FFFFFF' : textColor,
                            fontSize: 12,
                            fontWeight: '600',
                          }}>
                          {v.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {activeAzurePreset.styles.length > 1 && (
                <View style={{ gap: 6 }}>
                  <Text style={[styles.fieldLabel, { color: subTextColor }]}>朗读情感风格</Text>
                  <View style={styles.modeGrid}>
                    {activeAzurePreset.styles.map((st) => {
                      const active = activeAzureStyle === st;
                      return (
                        <Pressable
                          key={st}
                          onPress={() => setAzureConfig({ azureStyle: st })}
                          style={[
                            styles.chipBtn,
                            { backgroundColor: active ? '#007AFF' : inputBg },
                          ]}>
                          <Text
                            style={{
                              color: active ? '#FFFFFF' : textColor,
                              fontSize: 12,
                              fontWeight: '600',
                            }}>
                            {AZURE_STYLE_LABELS[st] ?? st}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}

              <View style={styles.azureActionRow}>
                <Pressable
                  onPress={() => void handleTestAzureAudition()}
                  style={[
                    styles.azureSecondaryBtn,
                    { borderColor: testingAzure ? '#FF3B30' : dividerColor },
                  ]}>
                  <Text
                    style={{
                      color: testingAzure ? '#FF3B30' : textColor,
                      fontSize: 13,
                      fontWeight: '600',
                    }}>
                    {testingAzure ? '停止试听' : '试听效果'}
                  </Text>
                </Pressable>
                <Pressable onPress={handleSaveAzureSettings} style={styles.azurePrimaryBtn}>
                  <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>
                    保存配置
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </View>

        {/* Purification / Replace Rules */}
        <View style={styles.sectionRow}>
          <Text style={[styles.sectionHeader, { color: subTextColor, marginTop: 0, marginBottom: 0 }]}>
            正文替换净化规则
          </Text>
          <Pressable onPress={() => setModalOpen(true)} style={styles.inlineAdd}>
            <Ionicons name="add-circle-outline" size={16} color="#007AFF" />
            <Text style={styles.inlineAddText}>新增规则</Text>
          </Pressable>
        </View>

        <View style={[styles.card, { backgroundColor: cardBg, paddingVertical: 4 }]}>
          {rules.map((rule, idx) => (
            <View
              key={rule.id}
              style={[
                styles.ruleRow,
                idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor },
              ]}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={[styles.ruleName, { color: textColor }]}>{rule.name}</Text>
                <Text style={[styles.rulePattern, { color: subTextColor }]} numberOfLines={1}>
                  {rule.pattern}
                </Text>
              </View>
              <Switch
                value={rule.enabled}
                onValueChange={() => void toggleRule(rule.id)}
                trackColor={{ false: isDark ? '#3A3A3C' : '#E5E5EA', true: '#34C759' }}
              />
              {!rule.id.startsWith('rule-clean-') && !rule.id.startsWith('rule-compact-') && (
                <Pressable
                  onPress={() => {
                    Alert.alert('删除净化规则', `确认删除「${rule.name}」？`, [
                      { text: '取消', style: 'cancel' },
                      {
                        text: '删除',
                        style: 'destructive',
                        onPress: () => void removeRule(rule.id),
                      },
                    ]);
                  }}
                  hitSlop={8}
                  style={{ marginLeft: 8, padding: 4 }}>
                  <Ionicons name="trash-outline" size={18} color="#FF3B30" />
                </Pressable>
              )}
            </View>
          ))}
        </View>

        {/* Storage & App Info */}
        <Text style={[styles.sectionHeader, { color: subTextColor }]}>存储与关于</Text>
        <View style={[styles.card, { backgroundColor: cardBg, paddingVertical: 4 }]}>
          <View style={styles.infoRow}>
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[styles.infoLabel, { color: textColor }]}>在线书籍章节缓存</Text>
              <Text style={[styles.cacheSub, { color: subTextColor }]}>
                已缓存 {onlineCachedChapters} 章 · 占用 {formatBytes(onlineCacheBytes)}
              </Text>
            </View>
            <Pressable
              onPress={handleClearOnlineCache}
              disabled={clearingCache || (onlineCachedChapters === 0 && onlineCacheBytes === 0)}
              style={[
                styles.clearCacheBtn,
                {
                  borderColor:
                    onlineCachedChapters > 0 || onlineCacheBytes > 0 ? '#FF3B30' : dividerColor,
                  opacity:
                    clearingCache || (onlineCachedChapters === 0 && onlineCacheBytes === 0)
                      ? 0.45
                      : 1,
                },
              ]}>
              <Text
                style={{
                  color:
                    onlineCachedChapters > 0 || onlineCacheBytes > 0 ? '#FF3B30' : subTextColor,
                  fontSize: 12,
                  fontWeight: '600',
                }}>
                {clearingCache ? '清理中…' : '清空缓存'}
              </Text>
            </Pressable>
          </View>
          <View
            style={[
              styles.infoRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor },
            ]}>
            <Text style={[styles.infoLabel, { color: textColor }]}>全部本地章节总占用</Text>
            <Text style={[styles.infoVal, { color: subTextColor }]}>{formatBytes(cacheBytes)}</Text>
          </View>
          <View
            style={[
              styles.infoRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor },
            ]}>
            <Text style={[styles.infoLabel, { color: textColor }]}>WebDAV / iCloud 同步</Text>
            <Text style={[styles.infoVal, { color: subTextColor }]}>Phase 4 规划中</Text>
          </View>
          <View
            style={[
              styles.infoRow,
              { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor },
            ]}>
            <Text style={[styles.infoLabel, { color: textColor }]}>软件声明</Text>
            <Text style={[styles.infoVal, styles.statementText, { color: subTextColor }]}>
              本软件仅用于开发学习与技术交流。
            </Text>
          </View>
        </View>
      </ScrollView>

      <Modal
        visible={modalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setModalOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: textColor }]}>新增正则净化规则</Text>
              <Pressable onPress={() => setModalOpen(false)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>取消</Text>
              </Pressable>
            </View>
            <TextInput
              value={ruleName}
              onChangeText={setRuleName}
              placeholder="规则名称（如：过滤求票尾注）"
              placeholderTextColor={subTextColor}
              style={[styles.input, { backgroundColor: inputBg, color: textColor }]}
            />
            <TextInput
              value={rulePattern}
              onChangeText={setRulePattern}
              placeholder="匹配正则表达式（如：本书首发.*?）"
              placeholderTextColor={subTextColor}
              style={[styles.input, { backgroundColor: inputBg, color: textColor }]}
            />
            <TextInput
              value={ruleReplacement}
              onChangeText={setRuleReplacement}
              placeholder="替换为（留空表示删除）"
              placeholderTextColor={subTextColor}
              style={[styles.input, { backgroundColor: inputBg, color: textColor }]}
            />
            <Pressable onPress={handleSaveRule} style={styles.saveBtn}>
              <Text style={styles.saveBtnText}>保存规则</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scrollContent: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 },
  title: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4, marginBottom: 14, paddingHorizontal: 2 },
  sectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 16,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  inlineAdd: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  inlineAddText: { color: '#007AFF', fontSize: 12, fontWeight: '600' },
  card: { borderRadius: 16, padding: 14 },
  modeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  modePill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  modePillText: { fontSize: 13, fontWeight: '600' },
  modeDesc: { fontSize: 12, marginTop: 10 },
  engineToggleRow: { flexDirection: 'row', gap: 8 },
  engineToggleBtn: {
    flex: 1,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  helperHint: { fontSize: 11, lineHeight: 16 },
  fieldLabel: { fontSize: 12, fontWeight: '600' },
  chipBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  secretRow: {
    height: 44,
    borderRadius: 12,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secretInput: {
    flex: 1,
    fontSize: 14,
  },
  azureActionRow: { flexDirection: 'row', gap: 10, marginTop: 2 },
  azureSecondaryBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  azurePrimaryBtn: {
    flex: 1.4,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ruleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  ruleName: { fontSize: 13, fontWeight: '500' },
  rulePattern: { fontSize: 11, marginTop: 3, fontFamily: 'monospace' },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  infoLabel: { fontSize: 14 },
  infoVal: { fontSize: 13 },
  statementText: { flexShrink: 1, marginLeft: 12, textAlign: 'right' },
  cacheSub: { fontSize: 11, marginTop: 2 },
  clearCacheBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    paddingBottom: 34,
    gap: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  modalTitle: { fontSize: 16, fontWeight: '700' },
  input: {
    height: 44,
    borderRadius: 12,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  saveBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
});
