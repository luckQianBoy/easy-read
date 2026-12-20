import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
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
import { getChapterCacheSizeBytes } from '@/db/storage';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';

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
  const pageTurnMode = useReaderStore((s) => s.pageTurnMode);
  const setPageTurnMode = useReaderStore((s) => s.setPageTurnMode);

  const [cacheBytes, setCacheBytes] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleReplacement, setRuleReplacement] = useState('');

  useFocusEffect(
    useCallback(() => {
      void getChapterCacheSizeBytes().then(setCacheBytes);
    }, [])
  );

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
            </View>
          ))}
        </View>

        {/* Storage & App Info */}
        <Text style={[styles.sectionHeader, { color: subTextColor }]}>存储与关于</Text>
        <View style={[styles.card, { backgroundColor: cardBg, paddingVertical: 4 }]}>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, { color: textColor }]}>本地章节占用空间</Text>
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
            <Text style={[styles.infoLabel, { color: textColor }]}>纯净阅读工具声明</Text>
            <Text style={[styles.infoVal, { color: subTextColor }]}>EasyRead v0.1 MVP</Text>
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
