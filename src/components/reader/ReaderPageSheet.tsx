import { Ionicons } from '@expo/vector-icons';
import { type LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';

import type { ReaderThemeConfig } from '@/constants/reader-themes';
import type { PageBlock, ReaderPage, TtsSegment } from '@/parsers/paginator';

export const PARAGRAPH_INDENT = '\u3000\u3000';

export function getParagraphStartIndex(block: PageBlock): number {
  return !block.isContinued && block.text.startsWith(PARAGRAPH_INDENT) ? block.paraIndex : -1;
}

interface ReaderParagraphProps {
  text: string;
  theme: ReaderThemeConfig;
  fontSize: number;
  linePx: number;
  horizontalPadding: number;
  fontFamily?: string;
  marginTop?: number;
  marginBottom?: number;
  highlight?: { start: number; end: number } | null;
  paraIndex: number;
  onSpeakParagraph?: (paraIndex: number) => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}

export function ReaderParagraph({
  text,
  theme,
  fontSize,
  linePx,
  horizontalPadding,
  fontFamily,
  marginTop,
  marginBottom,
  highlight,
  paraIndex,
  onSpeakParagraph,
  onLayout,
}: ReaderParagraphProps) {
  const showButton = paraIndex >= 0 && Boolean(onSpeakParagraph);
  const spacing = { marginTop, marginBottom };
  const content = (
    <Text
      pointerEvents="none"
      onLayout={showButton ? undefined : onLayout}
      style={[
        styles.paragraph,
        { color: theme.text, fontSize, lineHeight: linePx, fontFamily },
        !showButton && spacing,
      ]}>
      {highlight && highlight.end > highlight.start ? (
        <>
          {text.slice(0, highlight.start)}
          <Text style={{ backgroundColor: theme.ttsHighlight }}>
            {text.slice(highlight.start, highlight.end)}
          </Text>
          {text.slice(highlight.end)}
        </>
      ) : (
        text
      )}
    </Text>
  );
  if (!showButton) return content;

  // Reach into the page margin for a wider touch target while the icon sits inside
  // the existing first-line indentation. The text keeps the same available width.
  const marginInset = Math.min(horizontalPadding, Math.max(0, 44 - fontSize * 2));
  const badgeColor = highlight ? theme.accent : theme.subText;
  return (
    <View
      pointerEvents="box-none"
      onLayout={onLayout}
      style={[spacing, { marginLeft: -marginInset, paddingLeft: marginInset }]}>
      {content}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`从第 ${paraIndex + 1} 段开始听`}
        accessibilityState={{ selected: Boolean(highlight) }}
        style={[styles.playTarget, { width: marginInset + fontSize * 2, height: linePx }]}
        onPress={(event) => {
          event.stopPropagation();
          onSpeakParagraph?.(paraIndex);
        }}>
        <View
          pointerEvents="none"
          style={[
            styles.playBadge,
            {
              width: fontSize * 1.1,
              height: fontSize * 0.75,
              marginRight: fontSize * 0.45,
              borderColor: highlight ? theme.accent : theme.border,
              backgroundColor: highlight ? theme.ttsHighlight : 'transparent',
            },
          ]}>
          <Ionicons name="play" size={Math.max(6, Math.round(fontSize * 0.41))} color={badgeColor} />
        </View>
      </Pressable>
    </View>
  );
}

interface ReaderPageSheetProps {
  page: ReaderPage;
  theme: ReaderThemeConfig;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  fontFamily?: string;
  width: number;
  height?: number;
  ttsHighlight?: TtsSegment | null;
  onSpeakParagraph?: (paraIndex: number) => void;
  onBlockLayout?: (blockIndex: number, y: number, height: number) => void;
}

export function ReaderPageSheet({
  page,
  theme,
  fontSize,
  lineHeight,
  horizontalPadding,
  fontFamily,
  width,
  height,
  ttsHighlight,
  onSpeakParagraph,
  onBlockLayout,
}: ReaderPageSheetProps) {
  const linePx = Math.round(fontSize * lineHeight);
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.sheet,
        height === undefined ? styles.fill : { height },
        { width, backgroundColor: theme.background, paddingHorizontal: horizontalPadding },
      ]}>
      {page.isFirstPageOfChapter && (
        <Text
          pointerEvents="none"
          style={[
            styles.chapterTitle,
            {
              color: theme.text,
              fontSize: fontSize + 5,
              lineHeight: Math.round((fontSize + 5) * 1.4),
              fontFamily,
            },
          ]}>
          {ttsHighlight?.isTitle ? (
            <Text style={{ backgroundColor: theme.ttsHighlight }}>{page.chapterTitle}</Text>
          ) : (
            page.chapterTitle
          )}
        </Text>
      )}
      {page.blocks.map((block, index) => {
        const isHit =
          ttsHighlight != null &&
          !ttsHighlight.isTitle &&
          ttsHighlight.blockIndex === index &&
          ttsHighlight.endOffset > ttsHighlight.startOffset;
        const start = isHit ? Math.max(0, Math.min(ttsHighlight.startOffset, block.text.length)) : 0;
        const end = isHit ? Math.max(start, Math.min(ttsHighlight.endOffset, block.text.length)) : 0;
        return (
          <ReaderParagraph
            key={index}
            text={block.text}
            theme={theme}
            fontSize={fontSize}
            linePx={linePx}
            horizontalPadding={horizontalPadding}
            fontFamily={fontFamily}
            marginTop={index > 0 ? page.paraGapPx : 0}
            highlight={end > start ? { start, end } : null}
            paraIndex={getParagraphStartIndex(block)}
            onSpeakParagraph={onSpeakParagraph}
            onLayout={
              onBlockLayout
                ? (e) => {
                    onBlockLayout(index, e.nativeEvent.layout.y, e.nativeEvent.layout.height);
                  }
                : undefined
            }
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    paddingTop: 6,
  },
  fill: {
    flex: 1,
  },
  chapterTitle: {
    fontWeight: '700',
    marginBottom: 16,
    letterSpacing: 0.3,
  },
  paragraph: {
    textAlign: 'justify',
  },
  playTarget: {
    position: 'absolute',
    left: 0,
    top: 0,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  playBadge: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
