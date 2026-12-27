import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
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
import {
  type ConsolidationGroupMode,
  planSourceConsolidation,
} from '@/engine/sourceCleaner';
import { debugBookSource } from '@/engine/sourceRunner';
import {
  BUILTIN_SUBSCRIPTION_PRESETS,
  type BuiltinSubscriptionPreset,
  createSubscriptionFromPreset,
  formatRelativeSyncTime,
  NOVEL_TICKMAO_EXTENDED_URL,
  stableSubscriptionId,
  SUBSCRIPTION_INTERVAL_OPTIONS,
} from '@/engine/sourceSubscription';
import {
  buildVeneraBookSourceRecord,
  buildVeneraFetchCandidates,
  fetchTextWithMirrors,
  inspectVeneraSourceCapabilities,
  isVeneraJsSourceCode,
  isVeneraSourceRecord,
  loginVeneraSource,
  logoutVeneraSource,
  parseVeneraIndexJson,
  parseVeneraSourceEnvelope,
  updateVeneraSourceSettings,
  VENERA_CN_INDEX_URL,
  VENERA_OFFICIAL_INDEX_URL,
  type VeneraIndexEntry,
  type VeneraSourceCapabilities,
} from '@/engine/veneraRuntime';
import { useLibraryStore } from '@/store/useLibraryStore';
import type { BookSourceRecord, SourceSubscription } from '@/types/models';

const RECOMMENDED_VENERA_KEYS = new Set([
  'copy_manga',
  'baozi',
  'dm5',
  'manhuaren',
  'ikmmh_v2',
  'guazimanhua',
  'ffppt',
  'Komiic',
  'picacg',
  'jm',
  'manwaba',
  'zaimanhua',
]);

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
  const subscriptions = useLibraryStore((s) => s.subscriptions);
  const syncingSubscriptionIds = useLibraryStore((s) => s.syncingSubscriptionIds);
  const importBookSources = useLibraryStore((s) => s.importBookSources);
  const toggleSource = useLibraryStore((s) => s.toggleSource);
  const removeSource = useLibraryStore((s) => s.removeSource);
  const removeSourcesBatch = useLibraryStore((s) => s.removeSourcesBatch);
  const updateSourcesStatusBatch = useLibraryStore((s) => s.updateSourcesStatusBatch);
  const updateSourceRawJson = useLibraryStore((s) => s.updateSourceRawJson);
  const consolidateBookSources = useLibraryStore((s) => s.consolidateBookSources);
  const saveSubscription = useLibraryStore((s) => s.saveSubscription);
  const removeSubscription = useLibraryStore((s) => s.removeSubscription);
  const syncSubscription = useLibraryStore((s) => s.syncSubscription);
  const syncDueSubscriptions = useLibraryStore((s) => s.syncDueSubscriptions);

  // Import modal state
  const [modalVisible, setModalVisible] = useState(false);
  const [importGroupInput, setImportGroupInput] = useState('');
  const [inputText, setInputText] = useState('');
  const [saveAsSubscription, setSaveAsSubscription] = useState(true);
  const [busy, setBusy] = useState(false);

  // Subscriptions manager modal state
  const [subsModalVisible, setSubsModalVisible] = useState(false);

  // Venera index picker modal state
  const [veneraPicker, setVeneraPicker] = useState<{
    groupName: string;
    sourceUrl: string;
    saveSubscription: boolean;
    entries: VeneraIndexEntry[];
  } | null>(null);
  const [veneraFilter, setVeneraFilter] = useState('');
  const [veneraSelectedKeys, setVeneraSelectedKeys] = useState<Record<string, boolean>>({});
  const [veneraImporting, setVeneraImporting] = useState<{ done: number; total: number } | null>(
    null
  );

  // Venera source config & login modal state
  const [configTarget, setConfigTarget] = useState<BookSourceRecord | null>(null);
  const [configCaps, setConfigCaps] = useState<VeneraSourceCapabilities | null>(null);
  const [configDraftSettings, setConfigDraftSettings] = useState<Record<string, unknown>>({});
  const [loginAccount, setLoginAccount] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  // Group expand/collapse state (stores expanded group names)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  // Instant source search & quick filter state
  const [sourceQuery, setSourceQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'novel' | 'comic' | 'enabled' | 'disabled'>('all');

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

  const trimmedSourceQuery = sourceQuery.trim().toLowerCase();
  const isFilteringSources = trimmedSourceQuery.length > 0 || sourceFilter !== 'all';

  const filteredSources = useMemo(() => {
    if (!isFilteringSources) return sources;
    return sources.filter((s) => {
      if (sourceFilter === 'novel' && s.bookType !== 'novel') return false;
      if (sourceFilter === 'comic' && s.bookType !== 'comic') return false;
      if (sourceFilter === 'enabled' && !s.enabled) return false;
      if (sourceFilter === 'disabled' && s.enabled) return false;
      if (!trimmedSourceQuery) return true;
      const gName = (s.groupName?.trim() || '默认分组').toLowerCase();
      const typeWord = s.bookType === 'comic' ? '漫画 comic' : '小说 novel';
      return (
        s.name.toLowerCase().includes(trimmedSourceQuery) ||
        gName.includes(trimmedSourceQuery) ||
        s.url.toLowerCase().includes(trimmedSourceQuery) ||
        typeWord.includes(trimmedSourceQuery)
      );
    });
  }, [sources, isFilteringSources, sourceFilter, trimmedSourceQuery]);

  // Group sources by groupName, ordered by most recently updated group first
  const groups = useMemo<SourceGroup[]>(() => {
    const map = new Map<string, SourceGroup>();
    for (const s of filteredSources) {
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
  }, [filteredSources]);

  const groupCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sources) {
      const gName = s.groupName?.trim() || '默认分组';
      map.set(gName, (map.get(gName) ?? 0) + 1);
    }
    return map;
  }, [sources]);

  const totalEnabled = useMemo(
    () => sources.reduce((acc, s) => acc + (s.enabled ? 1 : 0), 0),
    [sources]
  );

  // Flattened rows for smooth virtualized FlatList rendering
  // Auto-expand matching groups while searching or filtering so switches are immediately reachable.
  const rows = useMemo<ListRow[]>(() => {
    const out: ListRow[] = [];
    for (const group of groups) {
      out.push({ kind: 'group', key: `grp::${group.name}`, group });
      const isExpanded = isFilteringSources
        ? expandedGroups[group.name] !== false
        : Boolean(expandedGroups[group.name]);
      if (isExpanded) {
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
  }, [groups, expandedGroups, isFilteringSources]);

  const selectedIdList = useMemo(
    () => sources.filter((s) => selectedIds[s.id]).map((s) => s.id),
    [sources, selectedIds]
  );

  const toggleGroupExpand = (groupName: string) => {
    setExpandedGroups((prev) => {
      const current = isFilteringSources ? prev[groupName] !== false : Boolean(prev[groupName]);
      return { ...prev, [groupName]: !current };
    });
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

  const installedVeneraKeys = useMemo(() => {
    const map = new Map<string, BookSourceRecord>();
    for (const s of sources) {
      const env = parseVeneraSourceEnvelope(s);
      if (env?.key) map.set(env.key, s);
    }
    return map;
  }, [sources]);

  const filteredVeneraEntries = useMemo(() => {
    if (!veneraPicker) return [];
    const q = veneraFilter.trim().toLowerCase();
    if (!q) return veneraPicker.entries;
    return veneraPicker.entries.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.key.toLowerCase().includes(q) ||
        e.fileName.toLowerCase().includes(q)
    );
  }, [veneraPicker, veneraFilter]);

  const selectedVeneraEntries = useMemo(() => {
    if (!veneraPicker) return [];
    return veneraPicker.entries.filter((e) => veneraSelectedKeys[e.key]);
  }, [veneraPicker, veneraSelectedKeys]);

  const openVeneraIndexPicker = (
    entries: VeneraIndexEntry[],
    groupName: string,
    sourceUrl: string,
    shouldSaveSubscription: boolean
  ) => {
    const initial: Record<string, boolean> = {};
    let pickedAny = false;
    for (const entry of entries) {
      if (RECOMMENDED_VENERA_KEYS.has(entry.key)) {
        initial[entry.key] = true;
        pickedAny = true;
      }
    }
    if (!pickedAny) {
      for (const entry of entries.slice(0, 8)) {
        initial[entry.key] = true;
      }
    }
    setVeneraSelectedKeys(initial);
    setVeneraFilter('');
    setVeneraPicker({ groupName, sourceUrl, saveSubscription: shouldSaveSubscription, entries });
    setInputText('');
    setImportGroupInput('');
    setModalVisible(false);
  };

  const handleConfirmVeneraPickerImport = async () => {
    if (!veneraPicker || selectedVeneraEntries.length === 0 || veneraImporting) return;
    const targets = selectedVeneraEntries;
    setVeneraImporting({ done: 0, total: targets.length });

    const records: BookSourceRecord[] = [];
    const failedNames: string[] = [];
    let cursor = 0;
    let done = 0;

    const worker = async () => {
      while (cursor < targets.length) {
        const entry = targets[cursor++];
        try {
          const { text, resolvedUrl } = await fetchTextWithMirrors(entry.downloadUrls, 12_000);
          const existing = installedVeneraKeys.get(entry.key);
          const rec = buildVeneraBookSourceRecord(text, {
            groupName: veneraPicker.groupName,
            sourceUrl: resolvedUrl,
            fallbackName: entry.name,
            fallbackKey: entry.key,
            fallbackVersion: entry.version,
            existingRawJson: existing?.rawJson,
          });
          records.push(rec);
        } catch {
          failedNames.push(entry.name);
        } finally {
          done += 1;
          setVeneraImporting({ done, total: targets.length });
        }
      }
    };

    try {
      const workerCount = Math.min(4, targets.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (records.length === 0) {
        Alert.alert('导入失败', '所选 Venera 漫画源均下载或解析失败，请检查网络后重试。');
        return;
      }

      const count = await importBookSources(records);
      if (veneraPicker.saveSubscription && veneraPicker.sourceUrl) {
        const now = Date.now();
        const existingSub = subscriptions.find(
          (s) => s.url.trim().toLowerCase() === veneraPicker.sourceUrl.trim().toLowerCase()
        );
        await saveSubscription({
          id: existingSub?.id ?? stableSubscriptionId(veneraPicker.sourceUrl),
          name: existingSub?.name ?? veneraPicker.groupName,
          url: veneraPicker.sourceUrl,
          kind: 'venera_index',
          bookType: 'comic',
          groupName: veneraPicker.groupName,
          selectedKeys: targets.map((e) => e.key),
          intervalHours: existingSub?.intervalHours ?? 24,
          autoUpdate: existingSub?.autoUpdate ?? true,
          enabled: true,
          lastSyncedAt: now,
          lastSourceCount: count,
          lastError: null,
          createdAt: existingSub?.createdAt ?? now,
        });
      }
      setExpandedGroups((prev) => ({ ...prev, [veneraPicker.groupName]: true }));
      const groupName = veneraPicker.groupName;
      const savedSub = veneraPicker.saveSubscription;
      setVeneraPicker(null);

      const failHint =
        failedNames.length > 0 ? `\n以下 ${failedNames.length} 个未成功：${failedNames.join('、')}` : '';
      const subHint = savedSub ? '\n已自动加入「订阅」并开启定期更新。' : '';
      const loginHint = records.some((r) => r.ruleSummary.includes('支持登录'))
        ? '\n提示：哔咔（Picacg）等需登录的源，请点开分组点击「配置」登录账号后即可搜看。'
        : '';
      Alert.alert(
        'Venera 漫画源导入完成',
        `已成功导入 ${count} 个漫画源到分组「${groupName}」。${subHint}${failHint}${loginHint}`
      );
    } finally {
      setVeneraImporting(null);
    }
  };

  // --- Group One-Tap Enable All / Disable All ---
  const handleSetGroupEnabled = async (group: SourceGroup, enable: boolean) => {
    if (group.items.length === 0) return;
    await updateSourcesStatusBatch(
      group.items.map((s) => ({
        id: s.id,
        enabled: enable,
        ...(enable && s.latencyMs === -1 ? { latencyMs: null } : {}),
      }))
    );
  };

  // --- Subscription Handlers ---
  const handleSubscribePreset = async (preset: BuiltinSubscriptionPreset) => {
    const existing = subscriptions.find(
      (s) => s.id === preset.id || s.url.trim().toLowerCase() === preset.url.trim().toLowerCase()
    );
    const sub = existing ?? createSubscriptionFromPreset(preset);
    await saveSubscription(sub);
    const res = await syncSubscription(sub.id);
    if (res.ok) {
      setExpandedGroups((prev) => ({ ...prev, [sub.groupName]: true }));
      const skipNote =
        res.skippedDuplicateCount > 0
          ? `（另有 ${res.skippedDuplicateCount} 条与中文直连重复，已保留直连修复版）`
          : '';
      Alert.alert(
        '订阅并同步成功',
        `已订阅「${sub.name}」并同步 ${res.count} 条书源${skipNote}，后续将按周期自动更新。`
      );
    } else {
      Alert.alert('订阅已保存，但本次同步失败', res.error || '请检查网络后点击「立即更新」重试。');
    }
  };

  const handleSyncOneSubscription = async (sub: SourceSubscription) => {
    const res = await syncSubscription(sub.id);
    if (res.ok) {
      const skipNote =
        res.skippedDuplicateCount > 0
          ? `（另有 ${res.skippedDuplicateCount} 条已保留「中文直连修复」版本，未覆盖）`
          : '';
      Alert.alert('订阅已更新', `「${sub.name}」已同步最新 ${res.count} 条书源${skipNote}。`);
    } else {
      Alert.alert('更新失败', res.error || '无法拉取订阅链接，请稍后再试。');
    }
  };

  const handleSyncAllSubscriptions = async () => {
    if (subscriptions.length === 0) return;
    const { updatedCount, failedCount } = await syncDueSubscriptions(true);
    Alert.alert(
      '订阅同步完成',
      `成功更新 ${updatedCount} 个订阅${failedCount > 0 ? `，失败 ${failedCount} 个` : ''}。`
    );
  };

  const handleUpdateSubscriptionConfig = async (
    sub: SourceSubscription,
    patch: Partial<SourceSubscription>
  ) => {
    await saveSubscription({ ...sub, ...patch });
  };

  const handleDeleteSubscription = (sub: SourceSubscription) => {
    Alert.alert(
      '删除订阅',
      `确定取消订阅「${sub.name}」吗？（已导入到本地分组「${sub.groupName}」的书源会保留，仅停止自动更新）`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除订阅',
          style: 'destructive',
          onPress: () => void removeSubscription(sub.id),
        },
      ]
    );
  };

  // --- Venera Config & Account Login Modal ---
  const openVeneraConfigModal = (src: BookSourceRecord) => {
    const caps = inspectVeneraSourceCapabilities(src);
    if (!caps) return;
    const draft: Record<string, unknown> = {};
    for (const field of caps.settings) {
      draft[field.key] = field.value;
    }
    setConfigTarget(src);
    setConfigCaps(caps);
    setConfigDraftSettings(draft);
    setLoginAccount(caps.username ?? '');
    setLoginPassword('');
  };

  const handleVeneraLogin = async () => {
    if (!configTarget || loginBusy) return;
    if (!loginAccount.trim() || !loginPassword) {
      Alert.alert('提示', '请输入账号和密码');
      return;
    }
    setLoginBusy(true);
    try {
      const nextRawJson = await loginVeneraSource(configTarget, loginAccount.trim(), loginPassword);
      await updateSourceRawJson(configTarget.id, nextRawJson);
      const updatedRecord = { ...configTarget, rawJson: nextRawJson };
      setConfigTarget(updatedRecord);
      setConfigCaps(inspectVeneraSourceCapabilities(updatedRecord));
      setLoginPassword('');
      Alert.alert('登录成功', `「${configTarget.name}」账号已登录并保存凭证。`);
    } catch (err) {
      Alert.alert('登录失败', err instanceof Error ? err.message : String(err ?? '请检查账号密码或网络'));
    } finally {
      setLoginBusy(false);
    }
  };

  const handleVeneraLogout = async () => {
    if (!configTarget || loginBusy) return;
    setLoginBusy(true);
    try {
      const nextRawJson = await logoutVeneraSource(configTarget);
      await updateSourceRawJson(configTarget.id, nextRawJson);
      const updatedRecord = { ...configTarget, rawJson: nextRawJson };
      setConfigTarget(updatedRecord);
      setConfigCaps(inspectVeneraSourceCapabilities(updatedRecord));
      Alert.alert('已退出登录', `已清除「${configTarget.name}」的登录凭证与 Cookie。`);
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSaveVeneraSettings = async () => {
    if (!configTarget) return;
    const nextRawJson = updateVeneraSourceSettings(configTarget, configDraftSettings);
    await updateSourceRawJson(configTarget.id, nextRawJson);
    const updatedRecord = { ...configTarget, rawJson: nextRawJson };
    setConfigTarget(updatedRecord);
    setConfigCaps(inspectVeneraSourceCapabilities(updatedRecord));
    Alert.alert('配置已保存', `「${configTarget.name}」线路与选项已生效。`);
  };

  // --- Import Handlers (supports Legado JSON, Venera index.json / GitHub repo, and single .js) ---
  const handleImportFromInput = async () => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      Alert.alert('提示', '请输入书源 JSON、Venera 仓库链接或单源 .js 链接');
      return;
    }

    setBusy(true);
    try {
      const isUrl = /^https?:\/\//i.test(trimmed);
      let payload = trimmed;
      let resolvedUrl = trimmed;
      let repoHint: string | undefined;

      if (isUrl) {
        const candidates = buildVeneraFetchCandidates(trimmed);
        repoHint = candidates.repoHint;
        const fetched = await fetchTextWithMirrors(candidates.urls, 12_000);
        payload = fetched.text;
        resolvedUrl = fetched.resolvedUrl;
      }

      const defaultGroup =
        importGroupInput.trim() ||
        (repoHint ? `Venera · ${repoHint.split('/')[1]}` : '') ||
        inferImportGroupName({
          customName: importGroupInput,
          url: isUrl ? resolvedUrl : undefined,
        });

      // 1. Venera repository `index.json`
      if (isUrl) {
        const veneraEntries = parseVeneraIndexJson(payload, resolvedUrl);
        if (veneraEntries) {
          openVeneraIndexPicker(
            veneraEntries,
            defaultGroup || 'Venera 漫画源',
            resolvedUrl,
            saveAsSubscription
          );
          return;
        }
      }

      // 2. Single Venera `.js` ComicSource script
      if (isVeneraJsSourceCode(payload)) {
        const record = buildVeneraBookSourceRecord(payload, {
          groupName: importGroupInput.trim() || 'Venera 漫画源',
          sourceUrl: isUrl ? resolvedUrl : undefined,
        });
        await importBookSources([record]);
        if (isUrl && saveAsSubscription) {
          const now = Date.now();
          await saveSubscription({
            id: stableSubscriptionId(resolvedUrl),
            name: record.name,
            url: resolvedUrl,
            kind: 'venera_single',
            bookType: 'comic',
            groupName: record.groupName,
            selectedKeys: [],
            intervalHours: 24,
            autoUpdate: true,
            enabled: true,
            lastSyncedAt: now,
            lastSourceCount: 1,
            lastError: null,
            createdAt: now,
          });
        }
        setExpandedGroups((prev) => ({ ...prev, [record.groupName]: true }));
        setInputText('');
        setImportGroupInput('');
        setModalVisible(false);
        Alert.alert(
          'Venera 漫画源导入成功',
          `已导入漫画源「${record.name}」到分组「${record.groupName}」${isUrl && saveAsSubscription ? '，并已加入定期订阅。' : '。'}`
        );
        return;
      }

      // 3. Standard Legado 3.0 JSON
      const parsed = parseLegadoSourceJson(payload, defaultGroup);
      if (parsed.length === 0) {
        Alert.alert(
          '未识别到有效书源',
          '请确认内容符合 Legado 3.0 JSON 格式，或为有效的 Venera 漫画源链接（如 index.json / .js）。'
        );
        return;
      }

      const count = await importBookSources(parsed);
      const novelCnt = parsed.filter((s) => s.bookType === 'novel').length;
      const comicCnt = parsed.filter((s) => s.bookType === 'comic').length;
      if (isUrl && saveAsSubscription) {
        const now = Date.now();
        const existingSub = subscriptions.find(
          (s) => s.url.trim().toLowerCase() === resolvedUrl.trim().toLowerCase()
        );
        await saveSubscription({
          id: existingSub?.id ?? stableSubscriptionId(resolvedUrl),
          name: existingSub?.name ?? defaultGroup,
          url: resolvedUrl,
          kind: 'legado',
          bookType: comicCnt > novelCnt ? 'comic' : 'novel',
          groupName: defaultGroup,
          selectedKeys: [],
          intervalHours: existingSub?.intervalHours ?? 24,
          autoUpdate: existingSub?.autoUpdate ?? true,
          enabled: true,
          lastSyncedAt: now,
          lastSourceCount: count,
          lastError: null,
          createdAt: existingSub?.createdAt ?? now,
        });
      }
      const breakdown = comicCnt > 0 ? `（小说 ${novelCnt} · 漫画 ${comicCnt}）` : '';
      const subSuffix = isUrl && saveAsSubscription ? '\n已自动加入「订阅」并开启定期更新。' : '';
      setExpandedGroups((prev) => ({ ...prev, [defaultGroup]: true }));
      setInputText('');
      setImportGroupInput('');
      setModalVisible(false);
      Alert.alert(
        '导入成功',
        `已导入 ${count} 条书源${breakdown}到分组「${defaultGroup}」。${subSuffix}`
      );
    } catch (err) {
      Alert.alert('导入失败', err instanceof Error ? err.message : '解析书源出错');
    } finally {
      setBusy(false);
    }
  };

  const handleImportJsonFile = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', 'application/javascript', 'text/javascript', '*/*'],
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

      if (isVeneraJsSourceCode(raw)) {
        const record = buildVeneraBookSourceRecord(raw, {
          groupName: importGroupInput.trim() || 'Venera 漫画源',
          fallbackName: asset.name.replace(/\.js$/i, ''),
        });
        await importBookSources([record]);
        setExpandedGroups((prev) => ({ ...prev, [record.groupName]: true }));
        setImportGroupInput('');
        setModalVisible(false);
        Alert.alert('导入成功', `已导入 Venera 漫画源「${record.name}」到分组「${record.groupName}」。`);
        return;
      }

      const parsed = parseLegadoSourceJson(raw, groupName);
      if (parsed.length === 0) {
        Alert.alert('未识别到有效书源', '该文件中未找到 Legado 3.0 JSON 或 Venera JS 漫画源。');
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
    const linkedSubs = subscriptions.filter(
      (sub) => (sub.groupName?.trim() || '默认分组') === group.name
    );
    Alert.alert(
      `删除分组「${group.name}」`,
      `将同时删除该分组下的全部 ${group.items.length} 条书源${
        linkedSubs.length > 0 ? `，并自动取消关联的 ${linkedSubs.length} 个订阅` : ''
      }，确定删除吗？`,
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

  const runSourceConsolidation = async (mode: ConsolidationGroupMode) => {
    const plan = planSourceConsolidation(sources, {
      mode,
      removeDead: true,
      removeDisabled: true,
    });
    if (plan.finalCount === 0) {
      Alert.alert('提示', '精简后没有可保留的有效书源，请先启用部分书源或重新检测。');
      return;
    }
    await consolidateBookSources(plan.toUpsert, plan.toRemoveIds);
    setSelectedIds({});
    setEditMode(false);
    setExpandedGroups(
      mode === 'single_group'
        ? { 精选书源: true }
        : { 精选小说源: true, 精选漫画源: true }
    );
    const removedTotal =
      plan.deadRemovedCount + plan.disabledRemovedCount + plan.duplicateRemovedCount;
    Alert.alert(
      '精简完成',
      `已保留 ${plan.finalCount} 条有效书源${
        removedTotal > 0
          ? `（清理失效 ${plan.deadRemovedCount} 条、已停用 ${plan.disabledRemovedCount} 条、重复 ${plan.duplicateRemovedCount} 条）`
          : ''
      }，并已合并整理分组。`
    );
  };

  const handleOpenConsolidateMenu = () => {
    const previewSingle = planSourceConsolidation(sources, {
      mode: 'single_group',
      removeDead: true,
      removeDisabled: true,
    });
    const untestedCount = sources.filter((s) => s.enabled && s.latencyMs == null).length;
    const summary =
      `当前共 ${sources.length} 条（${groups.length} 组）：\n` +
      `• 已测不通：${previewSingle.deadRemovedCount} 条\n` +
      `• 已停用：${previewSingle.disabledRemovedCount} 条\n` +
      `• 重复域名/源：${previewSingle.duplicateRemovedCount} 条\n` +
      `• 精简后保留：${previewSingle.finalCount} 条` +
      (untestedCount > 0
        ? `\n\n提示：还有 ${untestedCount} 条未检测过，建议先点「先全量检测」自动淘汰死源再精简，效果更好。`
        : '');

    Alert.alert('一键精简并合并书源', summary, [
      { text: '取消', style: 'cancel' },
      ...(untestedCount > 0 && !checking
        ? [
            {
              text: '先全量检测',
              onPress: () => void startConnectivityCheck(sources, '全部书源'),
            },
          ]
        : []),
      {
        text: '全部合成 1 组',
        onPress: () => void runSourceConsolidation('single_group'),
      },
      {
        text: '按小说/漫画合 2 组',
        onPress: () => void runSourceConsolidation('by_type'),
      },
    ]);
  };

  const handleSwitchSubscriptionToFullAndSync = async (sub: SourceSubscription) => {
    await saveSubscription({ ...sub, selectedKeys: [] });
    await handleSyncOneSubscription({ ...sub, selectedKeys: [] });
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
    const kw =
      src.bookType === 'comic' && debugKeyword === '诡秘之主'
        ? '海贼王'
        : src.bookType !== 'comic' && debugKeyword === '海贼王'
          ? '诡秘之主'
          : debugKeyword;
    setDebugKeyword(kw);
    setDebugTarget(src);
    void runDebug(src, kw);
  };

  const handleLongPressSource = (item: BookSourceRecord) => {
    const isVenera = isVeneraSourceRecord(item);
    Alert.alert(item.name, item.url, [
      { text: '取消', style: 'cancel' },
      ...(isVenera
        ? [
            {
              text: '配置 / 登录',
              onPress: () => openVeneraConfigModal(item),
            },
          ]
        : []),
      {
        text: '调试',
        onPress: () => openDebugModal(item),
      },
      {
        text: '删除书源',
        style: 'destructive' as const,
        onPress: () => void removeSource(item.id),
      },
    ]);
  };

  const typeLabel = (t: BookSourceRecord['bookType']) =>
    t === 'comic' ? '漫画' : t === 'audio' ? '有声' : '文本';

  const dismissModalOrKeyboard = (close: () => void) => {
    if (Keyboard.isVisible()) {
      Keyboard.dismiss();
      return;
    }
    close();
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: bg }]} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.title, { color: textColor }]} numberOfLines={1}>
              书源管理
            </Text>
            <Text style={[styles.subtitle, { color: subTextColor }]} numberOfLines={1}>
              {groups.length} 组 · 启用 {totalEnabled} / 共 {sources.length} 条
            </Text>
          </View>
          <Pressable
            onPress={() => setModalVisible(true)}
            style={({ pressed }) => [styles.addBtn, pressed && { opacity: 0.85 }]}>
            <Ionicons name="add" size={16} color="#FFFFFF" />
            <Text style={styles.addBtnText}>导入</Text>
          </Pressable>
        </View>
        <View style={styles.headerActions}>
          <Pressable
            onPress={() => setSubsModalVisible(true)}
            style={[styles.chipBtn, { backgroundColor: cardBg, borderColor: dividerColor }]}>
            {syncingSubscriptionIds.length > 0 ? (
              <ActivityIndicator size="small" color="#7C3AED" />
            ) : (
              <Ionicons name="sync-outline" size={15} color="#7C3AED" />
            )}
            <Text style={[styles.chipBtnText, { color: '#7C3AED' }]} numberOfLines={1}>
              {subscriptions.length > 0 ? `订阅 (${subscriptions.length})` : '订阅'}
            </Text>
          </Pressable>
          {sources.length > 0 && (
            <>
              <Pressable
                onPress={() => void startConnectivityCheck(sources, '全部书源')}
                disabled={checking}
                style={[styles.chipBtn, { backgroundColor: cardBg, borderColor: dividerColor }]}>
                <Ionicons name="pulse-outline" size={15} color="#007AFF" />
                <Text style={styles.chipBtnText} numberOfLines={1}>
                  检测
                </Text>
              </Pressable>
              <Pressable
                onPress={handleOpenConsolidateMenu}
                disabled={checking}
                style={[styles.chipBtn, { backgroundColor: cardBg, borderColor: dividerColor }]}>
                <Ionicons name="sparkles-outline" size={15} color="#34C759" />
                <Text style={[styles.chipBtnText, { color: '#34C759' }]} numberOfLines={1}>
                  精简
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setEditMode((v) => !v);
                  setSelectedIds({});
                }}
                style={[
                  styles.chipBtn,
                  {
                    backgroundColor: editMode ? '#007AFF' : cardBg,
                    borderColor: editMode ? '#007AFF' : dividerColor,
                  },
                ]}>
                <Ionicons
                  name={editMode ? 'checkmark-done-outline' : 'options-outline'}
                  size={15}
                  color={editMode ? '#FFFFFF' : '#007AFF'}
                />
                <Text style={[styles.chipBtnText, editMode && { color: '#FFFFFF' }]} numberOfLines={1}>
                  {editMode ? '完成' : '管理'}
                </Text>
              </Pressable>
            </>
          )}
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

      {/* Instant Source Search & Quick Filter Bar */}
      {sources.length > 0 && (
        <View style={styles.searchSection}>
          <View
            style={[
              styles.sourceSearchBox,
              { backgroundColor: cardBg, borderColor: dividerColor },
            ]}>
            <Ionicons name="search-outline" size={16} color={subTextColor} />
            <TextInput
              value={sourceQuery}
              onChangeText={setSourceQuery}
              placeholder="搜索书源名称、分组或网址（如 拷贝、包子、起点）"
              placeholderTextColor={subTextColor}
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              style={[styles.sourceSearchInput, { color: textColor }]}
            />
            {sourceQuery.length > 0 && (
              <Pressable onPress={() => setSourceQuery('')} hitSlop={8}>
                <Ionicons name="close-circle" size={17} color={subTextColor} />
              </Pressable>
            )}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterChipsRow}>
            {(
              [
                { id: 'all', label: `全部 (${sources.length})` },
                { id: 'novel', label: '小说' },
                { id: 'comic', label: '漫画' },
                { id: 'enabled', label: `已启用 (${totalEnabled})` },
                { id: 'disabled', label: `已停用 (${sources.length - totalEnabled})` },
              ] as const
            ).map((opt) => {
              const active = sourceFilter === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setSourceFilter(opt.id)}
                  style={[
                    styles.filterChipPill,
                    {
                      backgroundColor: active ? '#007AFF' : cardBg,
                      borderColor: active ? '#007AFF' : dividerColor,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.filterChipText,
                      { color: active ? '#FFFFFF' : subTextColor },
                    ]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
            {isFilteringSources && (
              <View style={styles.filterMatchTag}>
                <Text style={styles.filterMatchText}>
                  匹配 {filteredSources.length} 条
                </Text>
              </View>
            )}
          </ScrollView>
        </View>
      )}

      {/* Collapsible Grouped List */}
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.listContent,
          editMode && { paddingBottom: 88 },
        ]}
        ListEmptyComponent={
          isFilteringSources ? (
            <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
              <Ionicons name="search-outline" size={34} color={subTextColor} />
              <Text style={[styles.emptyTitle, { color: textColor }]}>未找到匹配的书源</Text>
              <Text style={[styles.emptySub, { color: subTextColor }]}>
                没有符合当前关键词或筛选条件的书源，可尝试换个关键词或清空筛选。
              </Text>
              <Pressable
                onPress={() => {
                  setSourceQuery('');
                  setSourceFilter('all');
                }}
                style={styles.clearFilterBtn}>
                <Text style={styles.clearFilterBtnText}>清空筛选</Text>
              </Pressable>
            </View>
          ) : (
            <View style={[styles.emptyCard, { backgroundColor: cardBg }]}>
              <Ionicons name="link-outline" size={38} color={subTextColor} />
              <Text style={[styles.emptyTitle, { color: textColor }]}>暂未导入任何书源</Text>
              <Text style={[styles.emptySub, { color: subTextColor }]}>
                点右上角「+ 导入」支持粘贴 Legado 3.0 订阅链接、JSON 或选择本地 `.json` 文件，同一次导入的书源会自动归为同一可折叠分组。
              </Text>
            </View>
          )
        }
        renderItem={({ item }) => {
          if (item.kind === 'group') {
            const { group } = item;
            const expanded = isFilteringSources
              ? expandedGroups[group.name] !== false
              : Boolean(expandedGroups[group.name]);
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
                <View style={styles.groupHeaderTop}>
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

                  <View style={{ flex: 1 }}>
                    <Text style={[styles.groupName, { color: textColor }]} numberOfLines={1}>
                      {group.name}
                    </Text>
                    <Text style={[styles.groupCount, { color: subTextColor }]}>
                      启用 {group.enabledCount} / {group.items.length} 条
                    </Text>
                  </View>
                </View>

                {!editMode && (
                  <View style={styles.groupQuickActions}>
                    <Pressable
                      onPress={() => void handleSetGroupEnabled(group, true)}
                      disabled={group.enabledCount === group.items.length}
                      hitSlop={4}
                      style={[
                        styles.groupMiniBtn,
                        { backgroundColor: inputBg },
                        group.enabledCount === group.items.length && { opacity: 0.45 },
                      ]}>
                      <Text style={{ color: '#28A745', fontSize: 11, fontWeight: '600' }}>
                        全开
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleSetGroupEnabled(group, false)}
                      disabled={group.enabledCount === 0}
                      hitSlop={4}
                      style={[
                        styles.groupMiniBtn,
                        { backgroundColor: inputBg },
                        group.enabledCount === 0 && { opacity: 0.45 },
                      ]}>
                      <Text style={{ color: '#FF9500', fontSize: 11, fontWeight: '600' }}>
                        全关
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void startConnectivityCheck(group.items, group.name)}
                      disabled={checking}
                      hitSlop={4}
                      style={[styles.groupMiniBtn, { backgroundColor: inputBg }]}>
                      <Text style={{ color: '#007AFF', fontSize: 11, fontWeight: '600' }}>
                        测本组
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleDeleteGroup(group)}
                      hitSlop={4}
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
          const veneraEnv = parseVeneraSourceEnvelope(src);
          const isVenera = veneraEnv !== null;
          const isVeneraLogged = Boolean(
            veneraEnv?.isLogged || veneraEnv?.data?.token || veneraEnv?.data?.account
          );

          return (
            <Pressable
              onPress={() =>
                editMode
                  ? toggleSelectOne(src.id)
                  : isVenera
                    ? openVeneraConfigModal(src)
                    : openDebugModal(src)
              }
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
                  {isVenera && (
                    <View style={styles.veneraPill}>
                      <Text style={styles.veneraPillText}>
                        {isVeneraLogged ? 'Venera · 已登录' : 'Venera'}
                      </Text>
                    </View>
                  )}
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
                  {!editMode && isVenera && (
                    <Pressable onPress={() => openVeneraConfigModal(src)} hitSlop={8}>
                      <Text style={styles.configLink}>配置</Text>
                    </Pressable>
                  )}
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

      {/* Import Modal (Legado JSON + Venera Repo/JS) */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => dismissModalOrKeyboard(() => setModalVisible(false))}
          />
          <View style={[styles.modalSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: textColor }]}>
                导入书源 / Venera 漫画源
              </Text>
              <Pressable onPress={() => setModalVisible(false)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>
            <ScrollView
              bounces={false}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}>
              <Text style={[styles.modalDesc, { color: subTextColor }]}>
                支持 Legado 3.0 小说/漫画 JSON、Venera 漫画仓库（index.json）或单源 .js，也可点击下方内置推荐源一键填入：
              </Text>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setInputText(NOVEL_TICKMAO_EXTENDED_URL);
                  setImportGroupInput('Tickmao 扩充小说源');
                }}
                style={[styles.veneraQuickBtn, { backgroundColor: inputBg }]}>
                <Ionicons name="library-outline" size={14} color="#007AFF" />
                <Text style={[styles.veneraQuickBtnText, { color: '#007AFF' }]} numberOfLines={1}>
                  小说推荐：Tickmao 扩充小说源（约 1044 条 · 最全定期校验）
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setInputText(VENERA_CN_INDEX_URL);
                  setImportGroupInput('Venera 中文漫画源（直连修复）');
                }}
                style={[styles.veneraQuickBtn, { backgroundColor: inputBg }]}>
                <Ionicons name="flash-outline" size={14} color="#16A34A" />
                <Text style={[styles.veneraQuickBtnText, { color: '#16A34A' }]} numberOfLines={1}>
                  漫画推荐 1：中文直连修复源（拷贝/包子/动漫屋/漫画人 64 源）
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setInputText(VENERA_OFFICIAL_INDEX_URL);
                  setImportGroupInput('Venera 官方漫画源');
                }}
                style={[styles.veneraQuickBtn, { backgroundColor: inputBg }]}>
                <Ionicons name="sparkles-outline" size={14} color="#7C3AED" />
                <Text style={styles.veneraQuickBtnText} numberOfLines={1}>
                  漫画推荐 2：官方 venera-configs（含哔咔 Picacg · 部分需代理）
                </Text>
              </Pressable>
              <TextInput
                value={importGroupInput}
                onChangeText={setImportGroupInput}
                placeholder="分组名称（可选，留空自动按文件名或仓库命名）"
                placeholderTextColor={subTextColor}
                style={[styles.groupInput, { backgroundColor: inputBg, color: textColor }]}
              />
              <TextInput
                value={inputText}
                onChangeText={setInputText}
                multiline
                placeholder='粘贴订阅链接、GitHub 仓库链接、.js 或 Legado JSON'
                placeholderTextColor={subTextColor}
                style={[styles.modalInput, { backgroundColor: inputBg, color: textColor }]}
              />
              <View style={styles.subToggleRow}>
                <View style={{ flex: 1, marginRight: 10 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', color: textColor }}>
                    保存为定期自动更新订阅
                  </Text>
                  <Text style={{ fontSize: 11, color: subTextColor, marginTop: 2 }}>
                    通过链接导入时自动加入「订阅」，启动 App 定期拉取最新规则
                  </Text>
                </View>
                <Switch
                  value={saveAsSubscription}
                  onValueChange={setSaveAsSubscription}
                  trackColor={{ false: isDark ? '#3A3A3C' : '#E5E5EA', true: '#34C759' }}
                />
              </View>
              <View style={styles.modalActions}>
                <Pressable
                  onPress={() => {
                    Keyboard.dismiss();
                    void handleImportJsonFile();
                  }}
                  style={[styles.secondaryBtn, { backgroundColor: inputBg }]}>
                  <Text style={[styles.secondaryBtnText, { color: textColor }]}>
                    选择 JSON / JS 文件
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    Keyboard.dismiss();
                    void handleImportFromInput();
                  }}
                  disabled={busy}
                  style={styles.primaryBtn}>
                  {busy ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.primaryBtnText}>解析并导入</Text>
                  )}
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Venera Repository Index Picker Modal */}
      <Modal
        visible={veneraPicker != null}
        transparent
        animationType="slide"
        onRequestClose={() => {
          if (!veneraImporting) setVeneraPicker(null);
        }}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() =>
              dismissModalOrKeyboard(() => {
                if (!veneraImporting) setVeneraPicker(null);
              })
            }
          />
          <View style={[styles.modalSheet, styles.tallSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={[styles.modalTitle, { color: textColor }]} numberOfLines={1}>
                  选择 Venera 漫画源（{veneraPicker?.entries.length ?? 0}）
                </Text>
                <Text style={{ fontSize: 11, color: subTextColor, marginTop: 2 }}>
                  导入到分组「{veneraPicker?.groupName}」· 勾选需要的漫画源即可
                </Text>
              </View>
              <Pressable
                disabled={veneraImporting != null}
                onPress={() => setVeneraPicker(null)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>

            <TextInput
              value={veneraFilter}
              onChangeText={setVeneraFilter}
              placeholder="搜索漫画源（如 哔咔 / 拷贝 / 包子 / 漫蛙）"
              placeholderTextColor={subTextColor}
              style={[styles.groupInput, { backgroundColor: inputBg, color: textColor }]}
            />

            <View style={styles.pickerQuickRow}>
              <Pressable
                onPress={() => {
                  if (!veneraPicker) return;
                  const next: Record<string, boolean> = {};
                  for (const e of veneraPicker.entries) {
                    if (RECOMMENDED_VENERA_KEYS.has(e.key)) next[e.key] = true;
                  }
                  setVeneraSelectedKeys(next);
                }}
                style={[styles.pickerQuickPill, { backgroundColor: inputBg }]}>
                <Text style={{ fontSize: 11, fontWeight: '600', color: '#7C3AED' }}>推荐精选</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  if (!veneraPicker) return;
                  const next: Record<string, boolean> = {};
                  for (const e of filteredVeneraEntries) next[e.key] = true;
                  setVeneraSelectedKeys(next);
                }}
                style={[styles.pickerQuickPill, { backgroundColor: inputBg }]}>
                <Text style={{ fontSize: 11, fontWeight: '600', color: '#007AFF' }}>全选</Text>
              </Pressable>
              <Pressable
                onPress={() => setVeneraSelectedKeys({})}
                style={[styles.pickerQuickPill, { backgroundColor: inputBg }]}>
                <Text style={{ fontSize: 11, fontWeight: '600', color: subTextColor }}>清空</Text>
              </Pressable>
              <Text style={{ marginLeft: 'auto', fontSize: 11, color: subTextColor }}>
                已选 {selectedVeneraEntries.length} 个
              </Text>
            </View>

            <FlatList
              data={filteredVeneraEntries}
              keyExtractor={(e) => e.key}
              keyboardShouldPersistTaps="handled"
              style={styles.pickerList}
              renderItem={({ item: entry }) => {
                const checked = Boolean(veneraSelectedKeys[entry.key]);
                const alreadyInstalled = installedVeneraKeys.has(entry.key);
                return (
                  <Pressable
                    onPress={() =>
                      setVeneraSelectedKeys((prev) => ({
                        ...prev,
                        [entry.key]: !prev[entry.key],
                      }))
                    }
                    style={[styles.pickerRow, { borderBottomColor: dividerColor }]}>
                    <Ionicons
                      name={checked ? 'checkbox' : 'square-outline'}
                      size={20}
                      color={checked ? '#007AFF' : subTextColor}
                    />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={[styles.sourceName, { color: textColor }]} numberOfLines={1}>
                          {entry.name}
                        </Text>
                        <View style={styles.veneraPill}>
                          <Text style={styles.veneraPillText}>v{entry.version}</Text>
                        </View>
                        {alreadyInstalled && (
                          <Text style={{ fontSize: 10, color: '#28A745', fontWeight: '600' }}>
                            已装(将更新)
                          </Text>
                        )}
                      </View>
                      <Text style={{ fontSize: 11, color: subTextColor, marginTop: 2 }}>
                        {entry.fileName}
                      </Text>
                    </View>
                  </Pressable>
                );
              }}
            />

            <Pressable
              onPress={() => void handleConfirmVeneraPickerImport()}
              disabled={selectedVeneraEntries.length === 0 || veneraImporting != null}
              style={[
                styles.primaryBtn,
                { flex: 0, marginTop: 12 },
                (selectedVeneraEntries.length === 0 || veneraImporting != null) && { opacity: 0.5 },
              ]}>
              {veneraImporting ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>
                    正在下载导入 {veneraImporting.done}/{veneraImporting.total}…
                  </Text>
                </View>
              ) : (
                <Text style={styles.primaryBtnText}>
                  导入已选 {selectedVeneraEntries.length} 个漫画源
                </Text>
              )}
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Venera Source Settings & Account Login Modal */}
      <Modal
        visible={configTarget != null && configCaps != null}
        transparent
        animationType="slide"
        onRequestClose={() => setConfigTarget(null)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => dismissModalOrKeyboard(() => setConfigTarget(null))}
          />
          <View style={[styles.modalSheet, styles.tallSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={[styles.modalTitle, { color: textColor }]} numberOfLines={1}>
                  配置 · {configCaps?.name}
                </Text>
                <Text style={{ fontSize: 11, color: subTextColor, marginTop: 2 }}>
                  Venera JS v{configCaps?.version} · key: {configCaps?.key}
                </Text>
              </View>
              <Pressable onPress={() => setConfigTarget(null)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView
              style={{ maxHeight: 420 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}>
              {/* Account Login Section */}
              {configCaps?.hasLogin && (
                <View style={[styles.configSection, { borderColor: dividerColor }]}>
                  <View style={styles.configSectionHeader}>
                    <Text style={[styles.configSectionTitle, { color: textColor }]}>账号登录</Text>
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '600',
                        color: configCaps.isLogged ? '#28A745' : '#FF9500',
                      }}>
                      {configCaps.isLogged
                        ? `已登录${configCaps.username ? ` (${configCaps.username})` : ''}`
                        : '未登录'}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11, color: subTextColor, marginBottom: 10 }}>
                    哔咔（Picacg）等源需登录账号才能搜索和看图；账号仅保存在本机 SQLite。
                  </Text>
                  <TextInput
                    value={loginAccount}
                    onChangeText={setLoginAccount}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="账号 / 邮箱"
                    placeholderTextColor={subTextColor}
                    style={[styles.groupInput, { backgroundColor: inputBg, color: textColor }]}
                  />
                  <TextInput
                    value={loginPassword}
                    onChangeText={setLoginPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="密码"
                    placeholderTextColor={subTextColor}
                    style={[styles.groupInput, { backgroundColor: inputBg, color: textColor }]}
                  />
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Pressable
                      onPress={() => void handleVeneraLogin()}
                      disabled={loginBusy}
                      style={[styles.primaryBtn, { height: 40 }]}>
                      {loginBusy ? (
                        <ActivityIndicator size="small" color="#FFFFFF" />
                      ) : (
                        <Text style={styles.primaryBtnText}>
                          {configCaps.isLogged ? '重新登录' : '登录并保存'}
                        </Text>
                      )}
                    </Pressable>
                    {configCaps.isLogged && (
                      <Pressable
                        onPress={() => void handleVeneraLogout()}
                        disabled={loginBusy}
                        style={[
                          styles.secondaryBtn,
                          { height: 40, flex: 0, paddingHorizontal: 14, backgroundColor: inputBg },
                        ]}>
                        <Text style={{ color: '#FF3B30', fontSize: 13, fontWeight: '600' }}>
                          退出
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              )}

              {/* Source Settings Section */}
              {configCaps && configCaps.settings.length > 0 && (
                <View style={[styles.configSection, { borderColor: dividerColor }]}>
                  <Text style={[styles.configSectionTitle, { color: textColor, marginBottom: 10 }]}>
                    线路与偏好设置
                  </Text>
                  {configCaps.settings.map((field) => {
                    const currentVal = configDraftSettings[field.key];
                    if (field.type === 'switch') {
                      return (
                        <View key={field.key} style={styles.settingSwitchRow}>
                          <Text style={[styles.settingLabel, { color: textColor, flex: 1 }]}>
                            {field.title}
                          </Text>
                          <Switch
                            value={Boolean(currentVal)}
                            onValueChange={(v) =>
                              setConfigDraftSettings((prev) => ({ ...prev, [field.key]: v }))
                            }
                            trackColor={{
                              false: isDark ? '#3A3A3C' : '#E5E5EA',
                              true: '#34C759',
                            }}
                          />
                        </View>
                      );
                    }
                    if (field.type === 'select' && field.options && field.options.length > 0) {
                      return (
                        <View key={field.key} style={{ marginBottom: 12 }}>
                          <Text style={[styles.settingLabel, { color: textColor, marginBottom: 6 }]}>
                            {field.title}
                          </Text>
                          <View style={styles.settingChipWrap}>
                            {field.options.map((opt) => {
                              const active = String(currentVal ?? '') === opt.value;
                              return (
                                <Pressable
                                  key={`${field.key}::${opt.value}`}
                                  onPress={() =>
                                    setConfigDraftSettings((prev) => ({
                                      ...prev,
                                      [field.key]: opt.value,
                                    }))
                                  }
                                  style={[
                                    styles.settingChip,
                                    {
                                      backgroundColor: active ? '#007AFF' : inputBg,
                                    },
                                  ]}>
                                  <Text
                                    style={{
                                      fontSize: 12,
                                      fontWeight: '600',
                                      color: active ? '#FFFFFF' : textColor,
                                    }}>
                                    {opt.text || opt.value || '默认'}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      );
                    }
                    return (
                      <View key={field.key} style={{ marginBottom: 12 }}>
                        <Text style={[styles.settingLabel, { color: textColor, marginBottom: 6 }]}>
                          {field.title}
                        </Text>
                        <TextInput
                          value={String(currentVal ?? '')}
                          onChangeText={(txt) =>
                            setConfigDraftSettings((prev) => ({ ...prev, [field.key]: txt }))
                          }
                          autoCapitalize="none"
                          autoCorrect={false}
                          placeholderTextColor={subTextColor}
                          style={[styles.groupInput, { backgroundColor: inputBg, color: textColor }]}
                        />
                      </View>
                    );
                  })}
                  <Pressable
                    onPress={() => void handleSaveVeneraSettings()}
                    style={[styles.primaryBtn, { flex: 0, height: 40, marginTop: 4 }]}>
                    <Text style={styles.primaryBtnText}>保存线路与配置</Text>
                  </Pressable>
                </View>
              )}

              {configCaps && !configCaps.hasLogin && configCaps.settings.length === 0 && (
                <Text style={{ color: subTextColor, fontSize: 13, paddingVertical: 16 }}>
                  该 Venera 漫画源无需登录或额外配置，直接前往「搜索 → 漫画」即可搜看。
                </Text>
              )}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Subscriptions Manager Modal */}
      <Modal
        visible={subsModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSubsModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setSubsModalVisible(false)}
          />
          <View style={[styles.modalSheet, styles.tallSheet, { backgroundColor: cardBg }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={[styles.modalTitle, { color: textColor }]}>书源定期订阅</Text>
                <Text style={{ fontSize: 11, color: subTextColor, marginTop: 2 }}>
                  到期后打开 App 自动静默更新，保留漫画账号登录态与配置
                </Text>
              </View>
              {subscriptions.length > 0 && (
                <Pressable
                  onPress={() => void handleSyncAllSubscriptions()}
                  disabled={syncingSubscriptionIds.length > 0}
                  style={[styles.groupMiniBtn, { backgroundColor: inputBg, marginRight: 10 }]}>
                  <Text style={{ color: '#007AFF', fontSize: 12, fontWeight: '600' }}>
                    {syncingSubscriptionIds.length > 0 ? '同步中…' : '全部更新'}
                  </Text>
                </Pressable>
              )}
              <Pressable onPress={() => setSubsModalVisible(false)}>
                <Text style={{ color: subTextColor, fontSize: 14 }}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 480 }} showsVerticalScrollIndicator={false}>
              {/* Active User Subscriptions */}
              <Text style={[styles.subSectionLabel, { color: subTextColor }]}>
                我的订阅（{subscriptions.length}）
              </Text>
              {subscriptions.length === 0 ? (
                <View style={[styles.configSection, { borderColor: dividerColor }]}>
                  <Text style={{ fontSize: 12, color: subTextColor, lineHeight: 18 }}>
                    暂未添加任何订阅。可直接点下方「内置定期更新源」一键订阅，或在「+ 导入」粘贴任意书源链接自动保存为订阅。
                  </Text>
                </View>
              ) : (
                subscriptions.map((sub) => {
                  const isSyncing = syncingSubscriptionIds.includes(sub.id);
                  const liveGroupCount =
                    groupCountMap.get(sub.groupName?.trim() || '默认分组') ?? 0;
                  const displayCount =
                    sub.lastSyncedAt > 0 ? liveGroupCount : sub.lastSourceCount;
                  return (
                    <View
                      key={sub.id}
                      style={[styles.configSection, { borderColor: dividerColor }]}>
                      <View style={styles.configSectionHeader}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                          <Text
                            style={[styles.configSectionTitle, { color: textColor, flexShrink: 1 }]}
                            numberOfLines={1}>
                            {sub.name}
                          </Text>
                          <View
                            style={[
                              styles.typePill,
                              sub.bookType === 'comic' && {
                                backgroundColor: 'rgba(124,58,237,0.14)',
                              },
                            ]}>
                            <Text
                              style={[
                                styles.typePillText,
                                sub.bookType === 'comic' && { color: '#7C3AED' },
                              ]}>
                              {sub.bookType === 'comic' ? '漫画' : '小说'}
                            </Text>
                          </View>
                        </View>
                        <Switch
                          value={sub.autoUpdate}
                          onValueChange={(v) =>
                            void handleUpdateSubscriptionConfig(sub, { autoUpdate: v })
                          }
                          trackColor={{
                            false: isDark ? '#3A3A3C' : '#E5E5EA',
                            true: '#34C759',
                          }}
                        />
                      </View>
                      <Text style={{ fontSize: 11, color: subTextColor, marginBottom: 6 }} numberOfLines={1}>
                        {formatRelativeSyncTime(sub.lastSyncedAt)} · 本组 {displayCount} 条
                        {sub.kind === 'venera_index'
                          ? sub.selectedKeys.length > 0
                            ? `（部分 ${sub.selectedKeys.length} 个）`
                            : '（全量）'
                          : ''}{' '}
                        · 分组「{sub.groupName}」
                      </Text>
                      {sub.lastError && (
                        <Text style={{ fontSize: 11, color: '#FF3B30', marginBottom: 6 }}>
                          上次同步提示：{sub.lastError}
                        </Text>
                      )}
                      <View style={styles.settingChipWrap}>
                        {SUBSCRIPTION_INTERVAL_OPTIONS.map((opt) => {
                          const active = sub.intervalHours === opt.hours;
                          return (
                            <Pressable
                              key={`${sub.id}::${opt.hours}`}
                              onPress={() =>
                                void handleUpdateSubscriptionConfig(sub, {
                                  intervalHours: opt.hours,
                                  autoUpdate: opt.hours > 0,
                                })
                              }
                              style={[
                                styles.settingChip,
                                { backgroundColor: active ? '#007AFF' : inputBg },
                              ]}>
                              <Text
                                style={{
                                  fontSize: 11,
                                  fontWeight: '600',
                                  color: active ? '#FFFFFF' : textColor,
                                }}>
                                {opt.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                        <Pressable
                          onPress={() => void handleSyncOneSubscription(sub)}
                          disabled={isSyncing}
                          style={[styles.primaryBtn, { height: 34 }]}>
                          {isSyncing ? (
                            <ActivityIndicator size="small" color="#FFFFFF" />
                          ) : (
                            <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>
                              立即更新
                            </Text>
                          )}
                        </Pressable>
                        {sub.kind === 'venera_index' && sub.selectedKeys.length > 0 && (
                          <Pressable
                            onPress={() => void handleSwitchSubscriptionToFullAndSync(sub)}
                            disabled={isSyncing}
                            style={[
                              styles.secondaryBtn,
                              { height: 34, borderColor: '#7C3AED', paddingHorizontal: 10 },
                            ]}>
                            <Text style={{ color: '#7C3AED', fontSize: 12, fontWeight: '600' }}>
                              切全量同步
                            </Text>
                          </Pressable>
                        )}
                        <Pressable
                          onPress={() => handleDeleteSubscription(sub)}
                          disabled={isSyncing}
                          style={[
                            styles.secondaryBtn,
                            { height: 34, flex: 0, paddingHorizontal: 12, backgroundColor: inputBg },
                          ]}>
                          <Text style={{ color: '#FF3B30', fontSize: 12, fontWeight: '600' }}>
                            取消订阅
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}

              {/* Built-in Recommended Periodic Subscriptions (1 Novel + 2 Comic) */}
              <Text style={[styles.subSectionLabel, { color: subTextColor, marginTop: 6 }]}>
                内置推荐定期更新源（1 小说 + 2 漫画）
              </Text>
              {BUILTIN_SUBSCRIPTION_PRESETS.map((preset) => {
                const alreadySub = subscriptions.find(
                  (s) =>
                    s.id === preset.id ||
                    s.url.trim().toLowerCase() === preset.url.trim().toLowerCase()
                );
                const isSyncing =
                  alreadySub != null && syncingSubscriptionIds.includes(alreadySub.id);
                return (
                  <View
                    key={preset.id}
                    style={[styles.configSection, { borderColor: dividerColor }]}>
                    <View style={styles.configSectionHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                        <Text
                          style={[styles.configSectionTitle, { color: textColor, flexShrink: 1 }]}
                          numberOfLines={1}>
                          {preset.name}
                        </Text>
                        <View
                          style={[
                            styles.typePill,
                            preset.bookType === 'comic' && {
                              backgroundColor: 'rgba(124,58,237,0.14)',
                            },
                          ]}>
                          <Text
                            style={[
                              styles.typePillText,
                              preset.bookType === 'comic' && { color: '#7C3AED' },
                            ]}>
                            {preset.bookType === 'comic' ? '漫画' : '小说'}
                          </Text>
                        </View>
                      </View>
                      {alreadySub ? (
                        <Text style={{ fontSize: 11, fontWeight: '600', color: '#28A745' }}>
                          已订阅
                        </Text>
                      ) : null}
                    </View>
                    <Text style={{ fontSize: 11, color: subTextColor, marginBottom: 8 }}>
                      {preset.description}
                    </Text>
                    <Pressable
                      onPress={() => void handleSubscribePreset(preset)}
                      disabled={isSyncing}
                      style={[
                        styles.primaryBtn,
                        {
                          flex: 0,
                          height: 34,
                          backgroundColor: alreadySub ? inputBg : '#007AFF',
                        },
                      ]}>
                      {isSyncing ? (
                        <ActivityIndicator
                          size="small"
                          color={alreadySub ? '#007AFF' : '#FFFFFF'}
                        />
                      ) : (
                        <Text
                          style={{
                            color: alreadySub ? '#007AFF' : '#FFFFFF',
                            fontSize: 12,
                            fontWeight: '600',
                          }}>
                          {alreadySub ? '立即同步更新' : '一键订阅并导入'}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Single-Source Debug Modal */}
      <Modal
        visible={debugTarget != null}
        transparent
        animationType="slide"
        onRequestClose={() => setDebugTarget(null)}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => dismissModalOrKeyboard(() => setDebugTarget(null))}
          />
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
            <ScrollView style={styles.debugConsole} keyboardShouldPersistTaps="handled">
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
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
    gap: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: { fontSize: 26, fontWeight: '700', letterSpacing: -0.4 },
  subtitle: { fontSize: 12, marginTop: 2 },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chipBtn: {
    flex: 1,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  chipBtnText: { color: '#007AFF', fontSize: 13, fontWeight: '600' },
  addBtn: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: '#007AFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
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
    paddingVertical: 12,
    marginTop: 10,
    gap: 8,
  },
  groupHeaderTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  groupHeaderExpanded: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  groupName: { fontSize: 15, fontWeight: '700' },
  groupCount: { fontSize: 11, marginTop: 2 },
  groupQuickActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    paddingLeft: 22,
  },
  groupMiniBtn: {
    paddingHorizontal: 10,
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
  veneraPill: {
    backgroundColor: 'rgba(124,58,237,0.14)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  veneraPillText: { color: '#7C3AED', fontSize: 10, fontWeight: '600' },
  latencyPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  sourceMeta: { fontSize: 11, flex: 1 },
  configLink: { color: '#7C3AED', fontSize: 12, fontWeight: '600' },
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
  tallSheet: { maxHeight: '84%' },
  subToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
    paddingHorizontal: 2,
  },
  subSectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 8,
  },
  veneraQuickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 11,
    marginBottom: 10,
  },
  veneraQuickBtnText: {
    color: '#7C3AED',
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  pickerQuickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  pickerQuickPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  pickerList: {
    maxHeight: 330,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  configSection: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
  },
  configSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  configSectionTitle: { fontSize: 14, fontWeight: '700' },
  settingSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    marginBottom: 6,
  },
  settingLabel: { fontSize: 13, fontWeight: '600' },
  settingChipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  settingChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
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
  searchSection: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 8,
  },
  sourceSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  sourceSearchInput: {
    flex: 1,
    fontSize: 13,
    paddingVertical: 0,
  },
  filterChipsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  filterChipPill: {
    height: 28,
    paddingHorizontal: 11,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  filterMatchTag: {
    paddingHorizontal: 8,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,122,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterMatchText: {
    color: '#007AFF',
    fontSize: 11,
    fontWeight: '600',
  },
  clearFilterBtn: {
    marginTop: 14,
    height: 34,
    paddingHorizontal: 18,
    borderRadius: 17,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearFilterBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
