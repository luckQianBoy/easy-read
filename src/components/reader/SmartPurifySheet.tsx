import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { ReaderThemeConfig } from '@/constants/reader-themes';
import {
  buildSmartPurifyRule,
  previewSmartPurifyRule,
  type SmartPurifyMode,
} from '@/engine/purifier';
import type { ReplaceRule } from '@/types/models';

export interface SmartPurifySheetProps {
  visible: boolean;
  initialText: string;
  chapterContent: string;
  bookId: string;
  bottomInset: number;
  theme: ReaderThemeConfig;
  onClose: () => void;
  onConfirm: (rule: ReplaceRule) => void;
}

const MODE_OPTIONS: { id: SmartPurifyMode; title: string; desc: string }[] = [
  {
    id: 'similar',
    title: '智能屏蔽类似句子（推荐）',
    desc: '自动泛化数字、章号、网址与邮箱（如「第 1 / 73 章」屏蔽所有章号）',
  },
  {
    id: 'tail_cutoff',
    title: '从本句起到章末全部清除',
    desc: '专治网页底部一整块翻页条、版权页脚、网页阅读设置浮层',
  },
  {
    id: 'exact',
    title: '仅精准屏蔽这一句',
    desc: '只删除完全一致的文本，绝不影响其他句子',
  },
];

export function SmartPurifySheet({
  visible,
  initialText,
  chapterContent,
  bookId,
  bottomInset,
  theme,
  onClose,
  onConfirm,
}: SmartPurifySheetProps) {
  const [draft, setDraft] = useState<{ seed: string; text: string }>({
    seed: initialText,
    text: initialText,
  });
  const sample = draft.seed === initialText ? draft.text : initialText;
  const setSample = (text: string) => setDraft({ seed: initialText, text });
  const [mode, setMode] = useState<SmartPurifyMode>('similar');
  const [scope, setScope] = useState<'global' | 'book'>('global');
  const [showRegex, setShowRegex] = useState(false);

  const preview = useMemo(() => {
    if (!sample.trim()) return null;
    return previewSmartPurifyRule(chapterContent, sample, mode);
  }, [chapterContent, sample, mode]);

  const handleConfirm = () => {
    if (!sample.trim()) return;
    const rule = buildSmartPurifyRule({
      sampleText: sample,
      mode,
      scope: scope === 'book' ? bookId : 'global',
    });
    if (!rule.pattern) return;
    onConfirm(rule);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.hudBackground,
              borderColor: theme.border,
              paddingBottom: Math.max(18, bottomInset + 12),
            },
          ]}>
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <View style={styles.headerLeft}>
              <Ionicons name="sparkles-outline" size={18} color={theme.accent} />
              <Text style={[styles.title, { color: theme.text }]}>一键智能屏蔽类似内容</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={20} color={theme.subText} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={styles.bodyContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            <Text style={[styles.hint, { color: theme.subText }]}>
              无需手写正则，已捕获长按的段落。可手动删减保留要屏蔽的关键片段：
            </Text>

            <TextInput
              value={sample}
              onChangeText={setSample}
              multiline
              placeholder="输入或编辑要屏蔽的句子"
              placeholderTextColor={theme.subText}
              style={[
                styles.input,
                {
                  color: theme.text,
                  borderColor: theme.border,
                  backgroundColor: theme.background,
                },
              ]}
            />

            <View style={styles.modeList}>
              {MODE_OPTIONS.map((opt) => {
                const active = mode === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setMode(opt.id)}
                    style={[
                      styles.modeCard,
                      {
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? theme.ttsHighlight : theme.background,
                      },
                    ]}>
                    <Text
                      style={{
                        color: active ? theme.accent : theme.text,
                        fontSize: 13,
                        fontWeight: '700',
                      }}>
                      {opt.title}
                    </Text>
                    <Text style={{ color: theme.subText, fontSize: 11, marginTop: 2 }}>
                      {opt.desc}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.metaRow}>
              <View style={styles.scopeRow}>
                {(
                  [
                    { id: 'global', label: '全部书籍生效' },
                    { id: 'book', label: '仅本书生效' },
                  ] as const
                ).map((item) => {
                  const active = scope === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => setScope(item.id)}
                      style={[
                        styles.scopePill,
                        {
                          backgroundColor: active ? theme.accent : theme.background,
                          borderColor: active ? theme.accent : theme.border,
                        },
                      ]}>
                      <Text
                        style={{
                          color: active ? '#FFFFFF' : theme.text,
                          fontSize: 12,
                          fontWeight: '600',
                        }}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable onPress={() => setShowRegex((v) => !v)} hitSlop={8}>
                <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                  {showRegex ? '隐藏正则' : '查看正则'}
                </Text>
              </Pressable>
            </View>

            {preview && (
              <View
                style={[
                  styles.previewBox,
                  { backgroundColor: theme.background, borderColor: theme.border },
                ]}>
                <Text style={{ color: theme.text, fontSize: 12, fontWeight: '600' }}>
                  本章预览：预计清除{' '}
                  <Text style={{ color: theme.accent }}>{preview.matchCount}</Text> 处（约{' '}
                  {preview.removedChars} 字）
                </Text>
                {showRegex && (
                  <Text
                    selectable
                    style={{
                      color: theme.subText,
                      fontSize: 11,
                      marginTop: 4,
                    }}>
                    {preview.pattern}
                  </Text>
                )}
              </View>
            )}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: theme.border }]}>
            <Pressable
              onPress={onClose}
              style={[styles.cancelBtn, { borderColor: theme.border }]}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>取消</Text>
            </Pressable>
            <Pressable
              disabled={!sample.trim()}
              onPress={handleConfirm}
              style={[
                styles.confirmBtn,
                {
                  backgroundColor: theme.accent,
                  opacity: sample.trim() ? 1 : 0.45,
                },
              ]}>
              <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '700' }}>
                确认屏蔽并立即净化
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    maxHeight: '86%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 16, fontWeight: '700' },
  bodyScroll: { flexGrow: 0 },
  bodyContent: { padding: 16, gap: 12 },
  hint: { fontSize: 12, lineHeight: 18 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    minHeight: 62,
    maxHeight: 110,
    fontSize: 13,
    textAlignVertical: 'top',
  },
  modeList: { gap: 8 },
  modeCard: {
    borderWidth: 1,
    borderRadius: 11,
    padding: 11,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  scopeRow: { flexDirection: 'row', gap: 8 },
  scopePill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  previewBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  cancelBtn: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
