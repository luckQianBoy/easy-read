import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { DesktopPalette } from '@/desktop/desktopTheme';
import {
  inferImportGroupName,
  parseLegadoSourceJson,
} from '@/engine/legadoImporter';
import {
  checkBookSources,
  type CheckSourcesProgress,
} from '@/engine/sourceChecker';
import {
  BUILTIN_SUBSCRIPTION_PRESETS,
  type BuiltinSubscriptionPreset,
  createSubscriptionFromPreset,
  formatRelativeSyncTime,
} from '@/engine/sourceSubscription';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { BookSourceRecord } from '@/types/models';

type SourceFilter = 'all' | 'novel' | 'comic' | 'enabled' | 'disabled';

interface SourceGroupBucket {
  groupName: string;
  items: BookSourceRecord[];
  enabledCount: number;
}

export interface DesktopSourcesProps {
  palette: DesktopPalette;
  onNotify: (message: string) => void;
}

export function DesktopSources({ palette, onNotify }: DesktopSourcesProps) {
  const sources = useLibraryStore((s) => s.sources);
  const subscriptions = useLibraryStore((s) => s.subscriptions);
  const syncingSubscriptionIds = useLibraryStore((s) => s.syncingSubscriptionIds);
  const toggleSource = useLibraryStore((s) => s.toggleSource);
  const removeSource = useLibraryStore((s) => s.removeSource);
  const removeSourcesBatch = useLibraryStore((s) => s.removeSourcesBatch);
  const updateSourcesStatusBatch = useLibraryStore((s) => s.updateSourcesStatusBatch);
  const importBookSources = useLibraryStore((s) => s.importBookSources);
  const saveSubscription = useLibraryStore((s) => s.saveSubscription);
  const removeSubscription = useLibraryStore((s) => s.removeSubscription);
  const syncSubscription = useLibraryStore((s) => s.syncSubscription);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [checkProgress, setCheckProgress] = useState<CheckSourcesProgress | null>(null);
  const checkAbortRef = useRef<AbortController | null>(null);

  // Import modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<'url' | 'json'>('url');
  const [importInput, setImportInput] = useState('');
  const [importGroup, setImportGroup] = useState('');
  const [importing, setImporting] = useState(false);

  // Subscription modal state
  const [subModalOpen, setSubModalOpen] = useState(false);

  // Confirm delete modal state
  const [confirmDelete, setConfirmDelete] = useState<{
    title: string;
    message: string;
    ids: string[];
  } | null>(null);

  const enabledCount = useMemo(() => sources.filter((s) => s.enabled).length, [sources]);
  const comicCount = useMemo(() => sources.filter((s) => s.bookType === 'comic').length, [sources]);

  const filteredSources = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sources.filter((s) => {
      if (filter === 'novel' && s.bookType === 'comic') return false;
      if (filter === 'comic' && s.bookType !== 'comic') return false;
      if (filter === 'enabled' && !s.enabled) return false;
      if (filter === 'disabled' && s.enabled) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.url.toLowerCase().includes(q) ||
        (s.groupName || '').toLowerCase().includes(q)
      );
    });
  }, [sources, query, filter]);

  const groups = useMemo<SourceGroupBucket[]>(() => {
    const map = new Map<string, BookSourceRecord[]>();
    for (const src of filteredSources) {
      const g = (src.groupName || '默认分组').trim() || '默认分组';
      const bucket = map.get(g);
      if (bucket) bucket.push(src);
      else map.set(g, [src]);
    }
    return Array.from(map.entries())
      .map(([groupName, items]) => ({
        groupName,
        items: [...items].sort((a, b) => {
          if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
          return a.name.localeCompare(b.name, 'zh-CN');
        }),
        enabledCount: items.filter((i) => i.enabled).length,
      }))
      .sort((a, b) => b.enabledCount - a.enabledCount || b.items.length - a.items.length);
  }, [filteredSources]);

  const isGroupExpanded = (groupName: string) => {
    if (query.trim().length > 0) return true;
    const saved = expandedGroups[groupName];
    if (saved !== undefined) return saved;
    return groups.length <= 3;
  };

  const toggleGroupExpand = (groupName: string) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupName]: !isGroupExpanded(groupName),
    }));
  };

  const runConnectivityCheck = async (targets: BookSourceRecord[], label: string) => {
    if (targets.length === 0) {
      onNotify('没有可检测的书源');
      return;
    }
    checkAbortRef.current?.abort();
    const ctrl = new AbortController();
    checkAbortRef.current = ctrl;
    setCheckProgress({ done: 0, total: targets.length, okCount: 0, failCount: 0 });
    try {
      const results = await checkBookSources(targets, {
        concurrency: 10,
        timeoutMs: 6500,
        signal: ctrl.signal,
        onProgress: (p) => setCheckProgress({ ...p }),
      });
      if (ctrl.signal.aborted) {
        onNotify(`已停止检测「${label}」`);
        return;
      }
      const updates = results.map((r) => ({
        id: r.sourceId,
        enabled: r.reachable,
        latencyMs: r.reachable ? r.latencyMs : -1,
      }));
      await updateSourcesStatusBatch(updates);
      const ok = results.filter((r) => r.reachable).length;
      const fail = results.length - ok;
      onNotify(`检测完成（${label}）：可用 ${ok} 条，已自动停用失效 ${fail} 条`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '书源检测失败');
    } finally {
      if (checkAbortRef.current === ctrl) {
        checkAbortRef.current = null;
      }
      setCheckProgress(null);
    }
  };

  const handleGroupSetEnabled = async (items: BookSourceRecord[], enabled: boolean) => {
    await updateSourcesStatusBatch(items.map((item) => ({ id: item.id, enabled })));
    onNotify(`${enabled ? '已启用' : '已停用'} ${items.length} 条书源`);
  };

  const handleInstallPreset = async (preset: BuiltinSubscriptionPreset) => {
    const existing = subscriptions.find((s) => s.id === preset.id || s.url === preset.url);
    const sub = existing ?? createSubscriptionFromPreset(preset);
    if (!existing) {
      await saveSubscription(sub);
    }
    onNotify(`正在同步「${preset.name}」...`);
    const res = await syncSubscription(sub.id);
    if (res.ok) {
      onNotify(`已同步「${preset.name}」：共 ${res.count} 条书源`);
    } else {
      onNotify(`同步失败：${res.error || '请检查网络连接'}`);
    }
  };

  const handleImportSubmit = async () => {
    const raw = importInput.trim();
    if (!raw) {
      onNotify(importMode === 'url' ? '请输入书源 JSON 链接' : '请粘贴 Legado 书源 JSON');
      return;
    }
    setImporting(true);
    try {
      let jsonText = raw;
      let inferredGroup = importGroup.trim();
      if (importMode === 'url') {
        if (!/^https?:\/\//i.test(raw)) {
          onNotify('请输入以 http:// 或 https:// 开头的链接');
          return;
        }
        const resp = await fetch(raw);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        jsonText = await resp.text();
        if (!inferredGroup) {
          inferredGroup = inferImportGroupName({ url: raw });
        }
      }
      const parsedSources = parseLegadoSourceJson(
        jsonText,
        inferredGroup || '手动导入'
      );
      if (parsedSources.length === 0) {
        onNotify('未解析到有效的 Legado 书源');
        return;
      }
      const count = await importBookSources(parsedSources);
      setImportOpen(false);
      setImportInput('');
      setImportGroup('');
      onNotify(`成功导入 ${count} 条书源`);
    } catch (e) {
      onNotify(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImporting(false);
    }
  };

  const handlePickJsonFile = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];
      const resp = await fetch(asset.uri);
      const text = await resp.text();
      setImportMode('json');
      setImportInput(text);
      if (!importGroup.trim() && asset.name) {
        setImportGroup(asset.name.replace(/\.(json|txt)$/i, ''));
      }
      onNotify(`已载入文件：${asset.name}`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '读取本地文件失败');
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    const ids = confirmDelete.ids;
    setConfirmDelete(null);
    if (ids.length === 1) {
      await removeSource(ids[0]);
      onNotify('已删除 1 条书源');
    } else {
      await removeSourcesBatch(ids);
      onNotify(`已删除 ${ids.length} 条书源`);
    }
  };

  const filterChips: { id: SourceFilter; label: string }[] = [
    { id: 'all', label: `全部 (${sources.length})` },
    { id: 'novel', label: `小说 (${sources.length - comicCount})` },
    { id: 'comic', label: `漫画 (${comicCount})` },
    { id: 'enabled', label: `已启用 (${enabledCount})` },
    { id: 'disabled', label: `已停用 (${sources.length - enabledCount})` },
  ];

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      {/* Top Header */}
      <View style={[styles.topBar, { borderBottomColor: palette.border }]}>
        <View style={styles.titleBlock}>
          <Text style={[styles.title, { color: palette.text }]}>书源管理</Text>
          <Text style={[styles.subtitle, { color: palette.subText }]}>
            已启用 {enabledCount} / 共 {sources.length} 条 · 点击分组可批量开关、测速或清理
          </Text>
        </View>

        <View style={styles.actionsRow}>
          <Pressable
            onPress={() => setSubModalOpen(true)}
            style={[styles.btn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
          >
            <Ionicons name="cloud-download-outline" size={15} color={palette.accent} />
            <Text style={[styles.btnText, { color: palette.text }]}>内置订阅 ({subscriptions.length})</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              if (checkProgress) {
                checkAbortRef.current?.abort();
              } else {
                const targets = filteredSources.length > 0 ? filteredSources : sources;
                void runConnectivityCheck(targets, '当前列表');
              }
            }}
            style={[
              styles.btn,
              {
                backgroundColor: checkProgress ? 'rgba(239,68,68,0.14)' : palette.subCardBg,
                borderColor: checkProgress ? palette.danger : palette.border,
              },
            ]}
          >
            <Ionicons
              name={checkProgress ? 'stop-circle-outline' : 'pulse-outline'}
              size={15}
              color={checkProgress ? palette.danger : palette.success}
            />
            <Text style={[styles.btnText, { color: checkProgress ? palette.danger : palette.text }]}>
              {checkProgress ? '停止检测' : '一键测活'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setImportOpen(true)}
            style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
          >
            <Ionicons name="add-outline" size={16} color="#FFFFFF" />
            <Text style={styles.primaryBtnText}>导入书源</Text>
          </Pressable>
        </View>
      </View>

      {/* Search & Filter Row */}
      <View style={[styles.filterBar, { borderBottomColor: palette.border }]}>
        <View style={[styles.searchBox, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
          <Ionicons name="search-outline" size={15} color={palette.subText} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="搜索书源名称、域名或分组..."
            placeholderTextColor={palette.subText}
            style={[styles.searchInput, { color: palette.text }]}
          />
          {query.length > 0 && (
            <Pressable onPress={() => setQuery('')}>
              <Ionicons name="close-circle" size={15} color={palette.subText} />
            </Pressable>
          )}
        </View>

        <View style={styles.chipsRow}>
          {filterChips.map((chip) => {
            const active = filter === chip.id;
            return (
              <Pressable
                key={chip.id}
                onPress={() => setFilter(chip.id)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? palette.accentSoft : palette.subCardBg,
                    borderColor: active ? palette.accent : palette.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: active ? palette.accent : palette.subText },
                  ]}
                >
                  {chip.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Progress banner when checking */}
      {checkProgress && (
        <View
          style={[
            styles.progressBanner,
            { backgroundColor: palette.accentSoft, borderBottomColor: palette.border },
          ]}
        >
          <ActivityIndicator size="small" color={palette.accent} />
          <Text style={[styles.progressText, { color: palette.text }]}>
            正在检测连通性：{checkProgress.done} / {checkProgress.total} · 可用{' '}
            <Text style={{ color: palette.success, fontWeight: '700' }}>{checkProgress.okCount}</Text> · 失效{' '}
            <Text style={{ color: palette.danger, fontWeight: '700' }}>{checkProgress.failCount}</Text>
          </Text>
        </View>
      )}

      {/* Groups & Table List */}
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator>
        {groups.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}>
            <Ionicons name="server-outline" size={40} color={palette.subText} />
            <Text style={[styles.emptyTitle, { color: palette.text }]}>
              {sources.length === 0 ? '还没有配置书源' : '没有匹配的书源'}
            </Text>
            <Text style={[styles.emptySub, { color: palette.subText }]}>
              {sources.length === 0
                ? '点击右上角「内置订阅」一键同步精选小说/漫画源，或导入 Legado 书源 JSON'
                : '试试更换搜索关键词或筛选条件'}
            </Text>
            {sources.length === 0 && (
              <Pressable
                onPress={() => setSubModalOpen(true)}
                style={[styles.primaryBtn, { backgroundColor: palette.accent, marginTop: 8 }]}
              >
                <Text style={styles.primaryBtnText}>打开内置订阅</Text>
              </Pressable>
            )}
          </View>
        ) : (
          groups.map((group) => {
            const expanded = isGroupExpanded(group.groupName);
            return (
              <View
                key={group.groupName}
                style={[styles.groupCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}
              >
                <View style={[styles.groupHeader, expanded && { borderBottomWidth: 1, borderBottomColor: palette.border }]}>
                  <Pressable
                    onPress={() => toggleGroupExpand(group.groupName)}
                    style={styles.groupTitlePress}
                  >
                    <Ionicons
                      name={expanded ? 'chevron-down' : 'chevron-forward'}
                      size={16}
                      color={palette.subText}
                    />
                    <Text style={[styles.groupName, { color: palette.text }]} numberOfLines={1}>
                      {group.groupName}
                    </Text>
                    <View style={[styles.countPill, { backgroundColor: palette.subCardBg }]}>
                      <Text style={[styles.countPillText, { color: palette.subText }]}>
                        {group.enabledCount} / {group.items.length} 启用
                      </Text>
                    </View>
                  </Pressable>

                  <View style={styles.groupActions}>
                    <Pressable
                      onPress={() => void handleGroupSetEnabled(group.items, true)}
                      style={[styles.miniBtn, { backgroundColor: palette.subCardBg }]}
                    >
                      <Text style={[styles.miniBtnText, { color: palette.text }]}>全开</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleGroupSetEnabled(group.items, false)}
                      style={[styles.miniBtn, { backgroundColor: palette.subCardBg }]}
                    >
                      <Text style={[styles.miniBtnText, { color: palette.subText }]}>全关</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void runConnectivityCheck(group.items, group.groupName)}
                      disabled={Boolean(checkProgress)}
                      style={[styles.miniBtn, { backgroundColor: palette.subCardBg }]}
                    >
                      <Text style={[styles.miniBtnText, { color: palette.accent }]}>测本组</Text>
                    </Pressable>
                    <Pressable
                      onPress={() =>
                        setConfirmDelete({
                          title: '删除整组书源',
                          message: `确认删除「${group.groupName}」中的 ${group.items.length} 条书源？`,
                          ids: group.items.map((i) => i.id),
                        })
                      }
                      style={[styles.miniBtn, { backgroundColor: 'rgba(239,68,68,0.12)' }]}
                    >
                      <Text style={[styles.miniBtnText, { color: palette.danger }]}>删组</Text>
                    </Pressable>
                  </View>
                </View>

                {expanded && (
                  <View>
                    {group.items.slice(0, 200).map((src, idx) => {
                      const latencyOk = typeof src.latencyMs === 'number' && src.latencyMs > 0;
                      const latencyFail = src.latencyMs === -1;
                      return (
                        <View
                          key={src.id}
                          style={[
                            styles.row,
                            idx > 0 && { borderTopWidth: 1, borderTopColor: palette.border },
                          ]}
                        >
                          <View
                            style={[
                              styles.statusDot,
                              {
                                backgroundColor: !src.enabled
                                  ? palette.subText
                                  : latencyFail
                                    ? palette.danger
                                    : palette.success,
                              },
                            ]}
                          />
                          <View style={styles.rowMain}>
                            <View style={styles.rowTitleLine}>
                              <Text style={[styles.rowName, { color: palette.text }]} numberOfLines={1}>
                                {src.name}
                              </Text>
                              <View
                                style={[
                                  styles.typeTag,
                                  {
                                    backgroundColor:
                                      src.bookType === 'comic'
                                        ? 'rgba(139,92,246,0.16)'
                                        : palette.accentSoft,
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.typeTagText,
                                    {
                                      color:
                                        src.bookType === 'comic' ? '#A78BFA' : palette.accent,
                                    },
                                  ]}
                                >
                                  {src.bookType === 'comic' ? '漫画' : '小说'}
                                </Text>
                              </View>
                            </View>
                            <Text style={[styles.rowUrl, { color: palette.subText }]} numberOfLines={1}>
                              {src.url}
                            </Text>
                          </View>

                          <View style={styles.latencyCol}>
                            {latencyOk ? (
                              <Text style={[styles.latencyText, { color: palette.success }]}>
                                {src.latencyMs}ms
                              </Text>
                            ) : latencyFail ? (
                              <Text style={[styles.latencyText, { color: palette.danger }]}>
                                不可达
                              </Text>
                            ) : (
                              <Text style={[styles.latencyText, { color: palette.subText }]}>
                                未测速
                              </Text>
                            )}
                          </View>

                          <Switch
                            value={src.enabled}
                            onValueChange={() => void toggleSource(src.id)}
                            trackColor={{ false: palette.border, true: palette.accent }}
                            thumbColor="#FFFFFF"
                          />

                          <Pressable
                            onPress={() =>
                              setConfirmDelete({
                                title: '删除书源',
                                message: `确认删除书源「${src.name}」？`,
                                ids: [src.id],
                              })
                            }
                            style={styles.iconDelBtn}
                          >
                            <Ionicons name="trash-outline" size={15} color={palette.subText} />
                          </Pressable>
                        </View>
                      );
                    })}
                    {group.items.length > 200 && (
                      <View style={[styles.moreNotice, { borderTopColor: palette.border }]}>
                        <Text style={[styles.moreNoticeText, { color: palette.subText }]}>
                          仅展示前 200 条（本组共 {group.items.length} 条），请使用上方搜索框精准定位
                        </Text>
                      </View>
                    )}
                  </View>
                )}
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Builtin Subscriptions Modal */}
      <Modal
        visible={subModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSubModalOpen(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setSubModalOpen(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[styles.modalCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>内置书源订阅</Text>
              <Pressable onPress={() => setSubModalOpen(false)}>
                <Ionicons name="close" size={20} color={palette.subText} />
              </Pressable>
            </View>
            <Text style={[styles.modalDesc, { color: palette.subText }]}>
              一键同步热门开源小说与漫画源，桌面端直连不限跨域
            </Text>

            <ScrollView style={{ maxHeight: 420 }}>
              {BUILTIN_SUBSCRIPTION_PRESETS.map((preset) => {
                const sub = subscriptions.find((s) => s.id === preset.id || s.url === preset.url);
                const isSyncing = sub ? syncingSubscriptionIds.includes(sub.id) : false;
                return (
                  <View
                    key={preset.id}
                    style={[
                      styles.presetCard,
                      { backgroundColor: palette.subCardBg, borderColor: palette.border },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <View style={styles.rowTitleLine}>
                        <Text style={[styles.presetName, { color: palette.text }]}>
                          {preset.name}
                        </Text>
                        <View
                          style={[
                            styles.typeTag,
                            {
                              backgroundColor:
                                preset.bookType === 'comic'
                                  ? 'rgba(139,92,246,0.16)'
                                  : palette.accentSoft,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.typeTagText,
                              { color: preset.bookType === 'comic' ? '#A78BFA' : palette.accent },
                            ]}
                          >
                            {preset.bookType === 'comic' ? '漫画' : '小说'}
                          </Text>
                        </View>
                      </View>
                      <Text style={[styles.presetDesc, { color: palette.subText }]}>
                        {preset.description}
                      </Text>
                      {sub && sub.lastSyncedAt > 0 && (
                        <Text style={[styles.presetMeta, { color: palette.success }]}>
                          已同步 {sub.lastSourceCount} 条 · {formatRelativeSyncTime(sub.lastSyncedAt)}
                        </Text>
                      )}
                    </View>

                    <View style={styles.presetBtns}>
                      <Pressable
                        disabled={isSyncing}
                        onPress={() => void handleInstallPreset(preset)}
                        style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
                      >
                        {isSyncing ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <Text style={styles.primaryBtnText}>{sub ? '立即同步' : '添加并同步'}</Text>
                        )}
                      </Pressable>
                      {sub && (
                        <Pressable
                          onPress={async () => {
                            await removeSubscription(sub.id);
                            onNotify(`已取消订阅「${sub.name}」`);
                          }}
                          style={[styles.miniBtn, { backgroundColor: palette.cardBg }]}
                        >
                          <Text style={[styles.miniBtnText, { color: palette.danger }]}>移除</Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Import Source Modal */}
      <Modal
        visible={importOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setImportOpen(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setImportOpen(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[styles.modalCard, { backgroundColor: palette.cardBg, borderColor: palette.border }]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>导入 Legado 书源</Text>
              <Pressable onPress={() => setImportOpen(false)}>
                <Ionicons name="close" size={20} color={palette.subText} />
              </Pressable>
            </View>

            <View style={styles.modeTabs}>
              <Pressable
                onPress={() => setImportMode('url')}
                style={[
                  styles.modeTab,
                  {
                    backgroundColor: importMode === 'url' ? palette.accentSoft : palette.subCardBg,
                    borderColor: importMode === 'url' ? palette.accent : palette.border,
                  },
                ]}
              >
                <Text style={{ color: importMode === 'url' ? palette.accent : palette.subText, fontSize: 13, fontWeight: '600' }}>
                  网络链接导入
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setImportMode('json')}
                style={[
                  styles.modeTab,
                  {
                    backgroundColor: importMode === 'json' ? palette.accentSoft : palette.subCardBg,
                    borderColor: importMode === 'json' ? palette.accent : palette.border,
                  },
                ]}
              >
                <Text style={{ color: importMode === 'json' ? palette.accent : palette.subText, fontSize: 13, fontWeight: '600' }}>
                  粘贴 JSON / 本地文件
                </Text>
              </Pressable>
              <Pressable
                onPress={() => void handlePickJsonFile()}
                style={[styles.modeTab, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Ionicons name="folder-open-outline" size={14} color={palette.text} />
                <Text style={{ color: palette.text, fontSize: 13, fontWeight: '600' }}>选择文件</Text>
              </Pressable>
            </View>

            <TextInput
              value={importGroup}
              onChangeText={setImportGroup}
              placeholder="可选：自定义分组名称（留空则自动识别）"
              placeholderTextColor={palette.subText}
              style={[
                styles.modalInputSingle,
                { backgroundColor: palette.subCardBg, borderColor: palette.border, color: palette.text },
              ]}
            />

            <TextInput
              value={importInput}
              onChangeText={setImportInput}
              placeholder={
                importMode === 'url'
                  ? '输入 https://...json 书源地址'
                  : '在此粘贴 Legado 书源 JSON 数组或对象...'
              }
              placeholderTextColor={palette.subText}
              multiline={importMode === 'json'}
              style={[
                importMode === 'json' ? styles.modalTextarea : styles.modalInputSingle,
                { backgroundColor: palette.subCardBg, borderColor: palette.border, color: palette.text },
              ]}
            />

            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => setImportOpen(false)}
                style={[styles.btn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.btnText, { color: palette.text }]}>取消</Text>
              </Pressable>
              <Pressable
                disabled={importing}
                onPress={() => void handleImportSubmit()}
                style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
              >
                {importing ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryBtnText}>解析并导入</Text>
                )}
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Confirm Delete Modal */}
      <Modal
        visible={Boolean(confirmDelete)}
        transparent
        animationType="fade"
        onRequestClose={() => setConfirmDelete(null)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setConfirmDelete(null)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.confirmCard,
              { backgroundColor: palette.cardBg, borderColor: palette.border },
            ]}
          >
            <Text style={[styles.modalTitle, { color: palette.text }]}>{confirmDelete?.title}</Text>
            <Text style={[styles.modalDesc, { color: palette.subText, marginTop: 8 }]}>
              {confirmDelete?.message}
            </Text>
            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => setConfirmDelete(null)}
                style={[styles.btn, { backgroundColor: palette.subCardBg, borderColor: palette.border }]}
              >
                <Text style={[styles.btnText, { color: palette.text }]}>取消</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleConfirmDelete()}
                style={[styles.primaryBtn, { backgroundColor: palette.danger }]}
              >
                <Text style={styles.primaryBtnText}>确认删除</Text>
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
    gap: 16,
    flexWrap: 'wrap',
  },
  titleBlock: { gap: 3 },
  title: { fontSize: 22, fontWeight: '700' },
  subtitle: { fontSize: 12 },
  actionsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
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
    paddingHorizontal: 15,
    paddingVertical: 8,
    borderRadius: 9,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 14,
    flexWrap: 'wrap',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    height: 36,
    minWidth: 260,
    flex: 1,
    maxWidth: 380,
  },
  searchInput: { flex: 1, fontSize: 13, outlineStyle: 'none' as never },
  chipsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: { fontSize: 12, fontWeight: '600' },
  progressBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 28,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  progressText: { fontSize: 13 },
  scrollContent: { padding: 24, gap: 14, maxWidth: 1200, width: '100%', alignSelf: 'center' },
  emptyCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 44,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  emptySub: { fontSize: 13, textAlign: 'center' },
  groupCard: {
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  groupTitlePress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  groupName: { fontSize: 14, fontWeight: '700' },
  countPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  countPillText: { fontSize: 11, fontWeight: '600' },
  groupActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  miniBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 },
  miniBtnText: { fontSize: 12, fontWeight: '600' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  rowMain: { flex: 1, gap: 2, minWidth: 0 },
  rowTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowName: { fontSize: 13, fontWeight: '600' },
  typeTag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5 },
  typeTagText: { fontSize: 10, fontWeight: '700' },
  rowUrl: { fontSize: 11 },
  latencyCol: { width: 64, alignItems: 'flex-end' },
  latencyText: { fontSize: 12, fontWeight: '600' },
  iconDelBtn: { padding: 6 },
  moreNotice: { borderTopWidth: 1, paddingVertical: 10, alignItems: 'center' },
  moreNoticeText: { fontSize: 12 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 620,
    borderRadius: 16,
    borderWidth: 1,
    padding: 22,
    gap: 14,
  },
  confirmCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 14,
    borderWidth: 1,
    padding: 22,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  modalTitle: { fontSize: 17, fontWeight: '700' },
  modalDesc: { fontSize: 13, lineHeight: 20 },
  presetCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 10,
  },
  presetName: { fontSize: 14, fontWeight: '700' },
  presetDesc: { fontSize: 12, marginTop: 4, lineHeight: 17 },
  presetMeta: { fontSize: 11, marginTop: 4, fontWeight: '600' },
  presetBtns: { alignItems: 'flex-end', gap: 6 },
  modeTabs: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  modeTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  modalInputSingle: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    height: 38,
    fontSize: 13,
    outlineStyle: 'none' as never,
  },
  modalTextarea: {
    borderWidth: 1,
    borderRadius: 9,
    padding: 12,
    minHeight: 160,
    fontSize: 12,
    textAlignVertical: 'top',
    outlineStyle: 'none' as never,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 14,
  },
});
