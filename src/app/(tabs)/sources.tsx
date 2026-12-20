import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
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

import {
  inferImportGroupName,
  parseLegadoSourceJson,
} from '@/engine/legadoImporter';
import type { SourceDebugLog } from '@/engine/legadoTypes';
import {
  checkBookSources,
  type CheckSourcesProgress,
} from '@/engine/sourceChecker';
import { debugBookSource } from '@/engine/sourceRunner';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { BookSourceRecord } from '@/types/models';

interface SourceGroup {
  name: string;
  items: BookSourceRecord[];
  enabledCount: number;
  latestUpdatedAt: number;
}

type ListRow =
  | { kind: 'group'; key: string; group: SourceGroup }
  | { kind: 'item'; key: string; source: BookSourceRecord; isLastInGroup: boolean };

export default function SourcesScreen() {
  const isDark = useColorScheme() === 'dark';
  const sources = useLibraryStore((s) => s.sources);
  const importBookSources = useLibraryStore((s) => s.importBookSources);
  const toggleSource = useLibraryStore((s) => s.toggleSource);
  const removeSource = useLibraryStore((s) => s.removeSource);
  const removeSourcesBatch = useLibraryStore((s) => s.removeSourcesBatch);
  const updateSourcesStatusBatch = useLibraryStore((s) => s.updateSourcesStatusBatch);

  // Import modal state
  const [modalVisible, setModalVisible] = useState(false);
  const [importGroupInput, setImportGroupInput] = useState('');
  const [inputText, setInputText] = useState('');
  const [busy, setBusy] = useState(false);

  // Group expand/collapse state (stores expanded group names)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  // Multi-select batch management state
  const [editMode, setEditMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});

  // Connectivity check state
  const [checking, setChecking] = useState(false);
  const [checkScopeLabel, setCheckScopeLabel] = useState('');
  const [checkProgress, setCheckProgress] = useState<CheckSourcesProgress | null>(null);
  const checkAbortRef = useRef<AbortController | null>(null);

  // Single-source debugger modal state
  const [debugTarget, setDebugTarget] = useState<BookSourceRecord | null>(null);
  const [debugKeyword, setDebugKeyword] = useState('诡秘之主');
  const [debugLogs, setDebugLogs] = useState<SourceDebugLog[]>([]);
  const [debugging, setDebugging] = useState(false);

  const bg = isDark ? '#000000' : '#F5F5F7';
  const cardBg = isDark ? '#1C1C1E' : '#FFFFFF';
  const textColor = isDark ? '#FFFFFF' : '#1C1C1E';
  const subTextColor = isDark ? '#8E8E93' : '#6E6E73';
  const inputBg = isDark ? '#2C2C2E' : '#F2F2F7';
  const dividerColor = isDark ? '#2C2C2E' : '#ECECEF';

  // Group sources by groupName, ordered by most recently updated group first
  const groups = useMemo<SourceGroup[]>(() => {
    const map = new Map<string, SourceGroup>();
    for (const s of sources) {
      const gName = s.groupName?.trim() || '默认分组';
      const existing = map.get(gName);
      if (!existing) {
        map.set(gName, {
          name: gName,
          items: [s],
          enabledCount: s.enabled ? 1 : 0,
          latestUpdatedAt: s.updatedAt,
        });
      } else {
        existing.items.push(s);
        if (s.enabled) existing.enabledCount++;
        if (s.updatedAt > existing.latestUpdatedAt) {
          existing.latestUpdatedAt = s.updatedAt;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt);
  }, [sources]);

  const totalEnabled = useMemo(
    () => sources.reduce((acc, s) => acc + (s.enabled ? 1 : 0), 0),
    [sources]
  );

  // Flattened rows for smooth virtualized FlatList rendering
  const rows = useMemo<ListRow[]>(() => {
    const out: ListRow[] = [];
    for (const group of groups) {
      out.push({ kind: 'group', key: `grp::${group.name}`, group });
      if (expandedGroups[group.name]) {
        group.items.forEach((src, idx) => {
          out.push({
            kind: 'item',
            key: `src::${src.id}`,
            source: src,
            isLastInGroup: idx === group.items.length - 1,
          });
        });
      }
    }
    return out;
  }, [groups, expandedGroups]);

  const selectedIdList = useMemo(
    () => sources.filter((s) => selectedIds[s.id]).map((s) => s.id),
    [sources, selectedIds]
  );

  const toggleGroupExpand = (groupName: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }));
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleSelectGroup = (group: SourceGroup) => {
    const allSelected = group.items.every((s) => selectedIds[s.id]);
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const s of group.items) {
        next[s.id] = !allSelected;
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    const allSelected = sources.length > 0 && selectedIdList.length === sources.length;
    if (allSelected) {
      setSelectedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const s of sources) next[s.id] = true;
      setSelectedIds(next);
    }
  };

  // --- Import Handlers (always assigns a shared batch group name) ---
  const handleImportFromInput = async () => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      Alert.alert('提示', '请输入书源 JSON 内容或订阅 URL');
      return;
    }

    setBusy(true);
    try {
      const isUrl = /^https?:\/\//i.test(trimmed);
      let jsonPayload = trimmed;
      if (isUrl) {
        const res = await fetch(trimmed);
        if (!res.ok) throw new Error(`请求失败（HTTP ${res.status}）`);
        jsonPayload = await res.text();
      }

      const groupName = inferImportGroupName({
        customName: importGroupInput,
        url: isUrl ? trimmed : undefined,
      });

      const parsed = parseLegadoSourceJson(jsonPayload, groupName);
      if (parsed.length === 0) {
        Alert.alert(
          '未识别到有效书源',
          '请确认内容符合 Legado 3.0 书源 JSON 格式（需包含 bookSourceName 与 bookSourceUrl）。'
        );
        return;
      }

      const count = await importBookSources(parsed);
      const novelCnt = parsed.filter((s) => s.bookType === 'novel').length;
      const comicCnt = parsed.filter((s) => s.bookType === 'comic').length;
      const breakdown = comicCnt > 0 ? `（小说 ${novelCnt} · 漫画 ${comicCnt}）` : '';
      setExpandedGroups((prev) => ({ ...prev, [groupName]: true }));
      setInputText('');
      setImportGroupInput('');
      setModalVisible(false);
      Alert.alert('导入成功', `已导入 ${count} 条书源${breakdown}到分组「${groupName}」。`);
    } catch (err) {
      Alert.alert('导入失败', err instanceof Error ? err.message : '解析书源出错');
    } finally {
      setBusy(false);
    }
  };

  const handleImportJsonFile = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];

      let raw = '';
      if (Platform.OS === 'web') {
        raw = asset.file ? await asset.file.text() : await (await fetch(asset.uri)).text();
      } else {
        raw = await new File(asset.uri).text();
      }

      const groupName = inferImportGroupName({
        customName: importGroupInput,
        fileName: asset.name,
      });

      const parsed = parseLegadoSourceJson(raw, groupName);
      if (parsed.length === 0) {
        Alert.alert('未识别到有效书源', '该文件中未找到 Legado 3.0 书源配置。');
        return;
      }

      const count = await importBookSources(parsed);
      const novelCnt = parsed.filter((s) => s.bookType === 'novel').length;
      const comicCnt = parsed.filter((s) => s.bookType === 'comic').length;
      const breakdown = comicCnt > 0 ? `（小说 ${novelCnt} · 漫画 ${comicCnt}）` : '';
      setExpandedGroups((prev) => ({ ...prev, [groupName]: true }));
      setImportGroupInput('');
      setModalVisible(false);
      Alert.alert('导入成功', `已导入 ${count} 条书源${breakdown}到分组「${groupName}」。`);
    } catch (err) {
      Alert.alert('导入失败', err instanceof Error ? err.message : '无法读取文件');
    }
  };

  // --- Connectivity Checker (auto-disables unreachable sources) ---
  const startConnectivityCheck = async (targetSources: BookSourceRecord[], scopeLabel: string) => {
    if (checking || targetSources.length === 0) return;

    const abortController = new AbortController();
    checkAbortRef.current = abortController;
    setChecking(true);
    setCheckScopeLabel(scopeLabel);
    setCheckProgress({ done: 0, total: targetSources.length, okCount: 0, failCount: 0 });

    try {
      const results = await checkBookSources(targetSources, {
        concurrency: 8,
        timeoutMs: 7000,
        signal: abortController.signal,
        onProgress: (prog) => {
          setCheckProgress(prog);
        },
      });

      if (results.length > 0) {
        // Persist latency and auto-disable unreachable sources in one SQLite transaction
        const updates = results.map((r) => ({
          id: r.sourceId,
          enabled: r.reachable,
          latencyMs: r.latencyMs,
        }));
        await updateSourcesStatusBatch(updates);
      }

      const okCount = results.filter((r) => r.reachable).length;
      const failCount = results.length - okCount;
      const aborted = abortController.signal.aborted;
      Alert.alert(
        aborted ? '已停止检测' : '书源检测完成',
        `已检测 ${results.length} 条（${scopeLabel}）：\n• 网络正常：${okCount} 条（已启用）\n• 网络不通：${failCount} 条（已自动停用）`
      );
    } finally {
      checkAbortRef.current = null;
      setChecking(false);
      setCheckProgress(null);
    }
  };

  const stopConnectivityCheck = () => {
    checkAbortRef.current?.abort();
  };

  // --- Batch & Group Deletion ---
  const handleDeleteGroup = (group: SourceGroup) => {
    Alert.alert(
      `删除分组「${group.name}」`,
      `将同时删除该分组下的全部 ${group.items.length} 条书源，确定删除吗？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除整组',
          style: 'destructive',
          onPress: () => void removeSourcesBatch(group.items.map((s) => s.id)),
        },
      ]
    );
  };

  const handleBatchDeleteSelected = () => {
    if (selectedIdList.length === 0) return;
    Alert.alert('批量删除书源', `确定删除已选中的 ${selectedIdList.length} 条书源吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          await removeSourcesBatch(selectedIdList);
          setSelectedIds({});
        },
      },
    ]);
  };

  const handleDeleteAllDisabled = () => {
    const disabledIds = sources.filter((s) => !s.enabled).map((s) => s.id);
    if (disabledIds.length === 0) {
      Alert.alert('提示', '当前没有已停用的书源');
      return;
    }
    Alert.alert(
      '清理已停用书源',
      `将删除全部 ${disabledIds.length} 条已停用（含检测不通）的书源，确定继续吗？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: `删除 ${disabledIds.length} 条`,
          style: 'destructive',
          onPress: async () => {
            await removeSourcesBatch(disabledIds);
            setSelectedIds({});
          },
        },
      ]
    );
  };

  const handleBatchEnableSelected = async (enable: boolean) => {
    if (selectedIdList.length === 0) return;
    await updateSourcesStatusBatch(selectedIdList.map((id) => ({ id, enabled: enable })));
  };

  // --- Single Source Debug ---
  const runDebug = async (src: BookSourceRecord, kw: string) => {
    setDebugging(true);
    setDebugLogs([{ timeMs: 0, level: 'info', message: `正在请求「${src.name}」…` }]);
    try {
      const logs = await debugBookSource(src, kw.trim() || '诡秘之主');
      setDebugLogs(logs);
    } finally {
      setDebugging(false);
    }
  };

  const openDebugModal = (src: BookSourceRecord) => {
    setDebugTarget(src);
    void runDebug(src, debugKeyword);
  };

  const handleLongPressSource = (item: BookSourceRecord) => {
    Alert.alert(item.name, item.url, [
      { text: '取消', style: 'cancel' },
      {
        text: '调试',
        onPress: () => openDebugModal(item),
      },
      {
        text: '删除书源',
        style: 'destructive',
        onPress: () => void removeSource(item.id),
      },
    ]);
  };

  const typeLabel = (t: BookSourceRecord['bookType']) =>
    t === 'comic' ? '漫画' : t === 'audio' ? '有声' : '文本';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: textColor }]}>书源管理</Text>
          <Text style={[styles.subtitle, { color: subTextColor }]}>
            {groups.length} 组 · 启用 {totalEnabled} / 共 {sources.length} 条
          </Text>
        </View>
        <View style={styles.headerActions}>
          {sources.length > 0 && (
            <>
              <Pressable
                onPress={() => void startConnectivityCheck(sources, '全部书源')}
                disabled={checking}
                style={[styles.chipBtn, { backgroundColor: cardBg }]}>
                <Ionicons name="pulse-outline" size={14} color="#007AFF" />
                <Text style={styles.chipBtnText}>检测</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setEditMode((v) => !v);
                  setSelectedIds({});
                }}
                style={[
                  styles.chipBtn,
                  { backgroundColor: editMode ? '#007AFF' : cardBg },
                ]}>
                <Text style={[styles.chipBtnText, editMode && { color: '#FFFFFF' }]}>
                  {editMode ? '完成' : '管理'}
                </Text>
              </Pressable>
            </>
          )}
          <Pressable
            onPress={() => setModalVisible(true)}
            style={({ pressed }) => [styles.addBtn, pressed && { opacity: 0.85 }]}>
            <Ionicons name="add" size={16} color="#FFFFFF" />
            <Text style={styles.addBtnText}>导入</Text>
          </Pressable>
        </View>
      </View>

      {/* Live Connectivity Check Progress Banner */}
      {checking && checkProgress && (
        <View style={[styles.checkBanner, { backgroundColor: cardBg, borderColor: dividerColor }]}>
          <View style={styles.checkBannerTop}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <ActivityIndicator size="small" color="#007AFF" />
              <Text style={[styles.checkBannerText, { color: textColor }]} numberOfLines={1}>
                检测{checkScopeLabel} {checkProgress.done}/{checkProgress.total} · 正常{' '}
                {checkProgress.okCount} · 不通 {checkProgress.failCount}
              </Text>
            </View>
            <Pressable onPress={stopConnectivityCheck} style={styles.stopCheckBtn}>
              <Text style={styles.stopCheckText}>停止</Text>
            </Pressable>
          </View>
          <View style={[styles.checkTrack, { backgroundColor: dividerColor }]}>
            <View
              style={[
                styles.checkFill,
                {
                  width: `${Math.round(
                    (checkProgress.done / Math.max(1, checkProgress.total)) * 100
                  )}%`,
                },
              ]}
            />
          </View>
        </View>
      )}

      {/* Collapsible Grouped List */}
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        contentContainerStyle={[
          styles.listContent,
          editMode && { paddingBottom: 88 },
        ]}
        ListEmptyComponent={
          <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
            <Ionicons name="link-outline" size={38} color={subTextColor} />
            <Text style={[styles.emptyTitle, { color: textColor }]}>暂未导入任何书源</Text>
            <Text style={[styles.emptySub, { color: subTextColor }]}>
              点右上角「+ 导入」支持粘贴 Legado 3.0 订阅链接、JSON 或选择本地 `.json` 文件，同一次导入的书源会自动归为同一可折叠分组。
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          if (item.kind === 'group') {
            const { group } = item;
            const expanded = Boolean(expandedGroups[group.name]);
            const allGroupSelected =
              editMode && group.items.every((s) => selectedIds[s.id]);
            const someGroupSelected =
              editMode && !allGroupSelected && group.items.some((s) => selectedIds[s.id]);

            return (
              <Pressable
                onPress={() => toggleGroupExpand(group.name)}
                style={[
                  styles.groupHeader,
                  { backgroundColor: cardBg },
                  expanded && styles.groupHeaderExpanded,
                ]}>
                {editMode && (
                  <Pressable
                    onPress={() => toggleSelectGroup(group)}
                    hitSlop={8}
                    style={{ marginRight: 8 }}>
                    <Ionicons
                      name={
                        allGroupSelected
                          ? 'checkbox'
                          : someGroupSelected
                            ? 'remove-circle'
                            : 'square-outline'
                      }
                      size={20}
                      color={allGroupSelected || someGroupSelected ? '#007AFF' : subTextColor}
                    />
                  </Pressable>
                )}

                <Ionicons
                  name={expanded ? 'chevron-down' : 'chevron-forward'}
                  size={16}
                  color={subTextColor}
                  style={{ marginRight: 6 }}
                />

                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={[styles.groupName, { color: textColor }]} numberOfLines={1}>
                    {group.name}
                  </Text>
                  <Text style={[styles.groupCount, { color: subTextColor }]}>
                    启用 {group.enabledCount} / {group.items.length} 条
                  </Text>
                </View>

                {!editMode && (
                  <View style={styles.groupQuickActions}>
                    <Pressable
                      onPress={() => void startConnectivityCheck(group.items, group.name)}
                      disabled={checking}
                      hitSlop={6}
                      style={[styles.groupMiniBtn, { backgroundColor: inputBg }]}>
                      <Text style={{ color: '#007AFF', fontSize: 11, fontWeight: '600' }}>
                        测本组
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleDeleteGroup(group)}
                      hitSlop={6}
                      style={[styles.groupMiniBtn, { backgroundColor: inputBg }]}>
                      <Text style={{ color: '#FF3B30', fontSize: 11, fontWeight: '600' }}>
                        删组
                      </Text>
                    </Pressable>
                  </View>
                )}
              </Pressable>
            );
          }

          const src = item.source;
          const isSelected = Boolean(selectedIds[src.id]);
          const isUnreachable = src.latencyMs === -1;

          return (
            <Pressable
              onPress={() => (editMode ? toggleSelectOne(src.id) : openDebugModal(src))}
              onLongPress={() => !editMode && handleLongPressSource(src)}
              style={[
                styles.sourceRow,
                {
                  backgroundColor: cardBg,
                  borderTopColor: dividerColor,
                },
                item.isLastInGroup && styles.sourceRowLast,
              ]}>
              {editMode && (
                <Ionicons
                  name={isSelected ? 'checkbox' : 'square-outline'}
                  size={20}
                  color={isSelected ? '#007AFF' : subTextColor}
                  style={{ marginRight: 10 }}
                />
              )}

              <View style={{ flex: 1, marginRight: 10 }}>
                <View style={styles.nameRow}>
                  <Text style={[styles.sourceName, { color: textColor }]} numberOfLines={1}>
                    {src.name}
                  </Text>
                  <View style={styles.typePill}>
                    <Text style={styles.typePillText}>{typeLabel(src.bookType)}</Text>
                  </View>
                  {src.latencyMs != null && (
                    <View
                      style={[
                        styles.latencyPill,
                        {
                          backgroundColor: isUnreachable
                            ? 'rgba(255,59,48,0.12)'
                            : 'rgba(52,199,89,0.14)',
                        },
                      ]}>
                      <Text
                        style={{
                          fontSize: 10,
                          fontWeight: '600',
                          color: isUnreachable ? '#FF3B30' : '#28A745',
                        }}>
                        {isUnreachable ? '不通' : `${src.latencyMs}ms`}
                      </Text>
                    </View>
                  )}
                </View>

                <View style={styles.metaRow}>
                  <Text style={[styles.sourceMeta, { color: subTextColor }]} numberOfLines={1}>
                    {src.ruleSummary} · {src.url}
                  </Text>
                  {!editMode && (
                    <Pressable onPress={() => openDebugModal(src)} hitSlop={8}>
                      <Text style={styles.debugLink}>调试</Text>
                    </Pressable>
                  )}
                </View>
              </View>

              {!editMode && (
                <Switch
                  value={src.enabled}
                  onValueChange={() => void toggleSource(src.id)}
                  trackColor={{ false: isDark ? '#3A3A3C' : '#E5E5EA', true: '#34C759' }}
                />
              )}
            </Pressable>
          );
        }}
      />

      {/* Multi-Select Bottom Batch Bar */}
      {editMode && (
        <View
          style={[
            styles.batchBar,
            { backgroundColor: cardBg, borderTopColor: dividerColor },
          ]}>
          <Pressable onPress={toggleSelectAll} style={styles.batchBtn}>
            <Text style={[styles.batchBtnText, { color: textColor }]}>
              {selectedIdList.length === sources.length && sources.length > 0 ? '取消全选' : '全选'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void handleBatchEnableSelected(true)}
            disabled={selectedIdList.length === 0}
            style={[styles.batchBtn, selectedIdList.length === 0 && { opacity: 0.4 }]}>
            <Text style={[styles.batchBtnText, { color: '#34C759' }]}>启用</Text>
          </Pressable>
          <Pressable
            onPress={() => void handleBatchEnableSelected(false)}
            disabled={selectedIdList.length === 0}
            style={[styles.batchBtn, selectedIdList.length === 0 && { opacity: 0.4 }]}>
            <Text style={[styles.batchBtnText, { color: '#FF9500' }]}>停用</Text>
          </Pressable>
          <Pressable onPress={handleDeleteAllDisabled} style={styles.batchBtn}>
            <Text style={[styles.batchBtnText, { color: '#FF3B30' }]}>删已停用</Text>
          </Pressable>
          <Pressable
            onPress={handleBatchDeleteSelected}
            disabled={selectedIdList.length === 0}
            style={[
              styles.batchDeleteBtn,
              selectedIdList.length === 0 && { opacity: 0.4 },
            ]}>
            <Text style={styles.batchDeleteText}>删除({selectedIdList.length})</Text>
          </Pressable>
        </View>
      )}

      {/* Import Modal (with Group Name input) */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: textColor }]}>导入 Legado 3.0 书源</Text>
              <Pressable onPress={() => setModalVisible(false)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>
            <Text style={[styles.modalDesc, { color: subTextColor }]}>
              同一次导入的书源会自动归入同一个可折叠分组，方便后续批量管理或删除。
            </Text>
            <TextInput
              value={importGroupInput}
              onChangeText={setImportGroupInput}
              placeholder="分组名称（可选，留空自动按文件名或链接命名）"
              placeholderTextColor={subTextColor}
              style={[styles.groupInput, { backgroundColor: inputBg, color: textColor }]}
            />
            <TextInput
              value={inputText}
              onChangeText={setInputText}
              multiline
              placeholder='粘贴 https://... 书源订阅链接或 [{"bookSourceName":...}]'
              placeholderTextColor={subTextColor}
              style={[styles.modalInput, { backgroundColor: inputBg, color: textColor }]}
            />
            <View style={styles.modalActions}>
              <Pressable
                onPress={handleImportJsonFile}
                style={[styles.secondaryBtn, { backgroundColor: inputBg }]}>
                <Text style={[styles.secondaryBtnText, { color: textColor }]}>选择 JSON 文件</Text>
              </Pressable>
              <Pressable
                onPress={handleImportFromInput}
                disabled={busy}
                style={styles.primaryBtn}>
                {busy ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryBtnText}>解析并导入</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Single-Source Debug Modal */}
      <Modal
        visible={debugTarget != null}
        transparent
        animationType="slide"
        onRequestClose={() => setDebugTarget(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: textColor }]} numberOfLines={1}>
                调试 · {debugTarget?.name}
              </Text>
              <Pressable onPress={() => setDebugTarget(null)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>
            <View style={styles.debugSearchRow}>
              <TextInput
                value={debugKeyword}
                onChangeText={setDebugKeyword}
                placeholder="测试书名…"
                placeholderTextColor={subTextColor}
                style={[styles.debugInput, { backgroundColor: inputBg, color: textColor }]}
              />
              <Pressable
                onPress={() => debugTarget && void runDebug(debugTarget, debugKeyword)}
                disabled={debugging}
                style={styles.debugRunBtn}>
                {debugging ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryBtnText}>重测</Text>
                )}
              </Pressable>
            </View>
            <ScrollView style={styles.debugConsole}>
              {debugLogs.map((log, idx) => (
                <Text
                  key={idx}
                  style={[
                    styles.debugLine,
                    log.level === 'ok' && { color: '#34D399' },
                    log.level === 'warn' && { color: '#FBBF24' },
                    log.level === 'error' && { color: '#F87171' },
                  ]}>
                  [{`${(log.timeMs / 1000).toFixed(2)}s`}] {log.message}
                </Text>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: { fontSize: 26, fontWeight: '700', letterSpacing: -0.4 },
  subtitle: { fontSize: 12, marginTop: 2 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chipBtn: {
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 17,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  chipBtnText: { color: '#007AFF', fontSize: 12, fontWeight: '600' },
  addBtn: {
    height: 34,
    paddingHorizontal: 11,
    borderRadius: 17,
    backgroundColor: '#007AFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  addBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  checkBanner: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  checkBannerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  checkBannerText: { fontSize: 12, fontWeight: '600', flex: 1 },
  stopCheckBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(255,59,48,0.14)',
  },
  stopCheckText: { color: '#FF3B30', fontSize: 12, fontWeight: '600' },
  checkTrack: { height: 4, borderRadius: 2, overflow: 'hidden' },
  checkFill: { height: '100%', backgroundColor: '#007AFF', borderRadius: 2 },
  listContent: { paddingHorizontal: 16, paddingBottom: 28 },
  emptyCard: {
    borderRadius: 18,
    padding: 24,
    alignItems: 'center',
    marginTop: 12,
  },
  emptyTitle: { fontSize: 15, fontWeight: '600', marginTop: 10 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  groupHeader: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 13,
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  groupHeaderExpanded: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  groupName: { fontSize: 15, fontWeight: '700' },
  groupCount: { fontSize: 11, marginTop: 2 },
  groupQuickActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  groupMiniBtn: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
  },
  sourceRow: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
  },
  sourceRowLast: {
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sourceName: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  typePill: {
    backgroundColor: 'rgba(0,122,255,0.12)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  typePillText: { color: '#007AFF', fontSize: 10, fontWeight: '600' },
  latencyPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  sourceMeta: { fontSize: 11, flex: 1 },
  debugLink: { color: '#007AFF', fontSize: 12, fontWeight: '600' },
  batchBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  batchBtn: { paddingHorizontal: 8, paddingVertical: 8 },
  batchBtnText: { fontSize: 12, fontWeight: '600' },
  batchDeleteBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#FF3B30',
  },
  batchDeleteText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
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
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  modalTitle: { fontSize: 16, fontWeight: '700', flex: 1, marginRight: 10 },
  modalDesc: { fontSize: 12, lineHeight: 18, marginBottom: 10 },
  groupInput: {
    height: 42,
    borderRadius: 12,
    paddingHorizontal: 12,
    fontSize: 13,
    marginBottom: 10,
  },
  modalInput: {
    height: 104,
    borderRadius: 14,
    padding: 12,
    fontSize: 13,
    textAlignVertical: 'top',
    marginBottom: 14,
  },
  modalActions: { flexDirection: 'row', gap: 10 },
  secondaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '600' },
  primaryBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  debugSearchRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  debugInput: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 13,
  },
  debugRunBtn: {
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  debugConsole: {
    maxHeight: 220,
    borderRadius: 14,
    backgroundColor: '#141416',
    padding: 12,
  },
  debugLine: {
    color: '#D1D5DB',
    fontSize: 12,
    lineHeight: 19,
    fontFamily: 'monospace',
    marginBottom: 4,
  },
});
