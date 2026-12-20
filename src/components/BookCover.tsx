import { Image } from 'expo-image';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  cleanBaseUrl,
  mergeHeadersCaseInsensitive,
  parseSourceHeaders,
} from '@/engine/httpClient';
import { DEFAULT_USER_AGENT } from '@/engine/jsRunner';
import { parseRawLegadoSource } from '@/engine/sourceRunner';
import type { Book, BookSourceRecord } from '@/types/models';

function buildCoverHeaders(
  book: Book,
  sourceRecord?: BookSourceRecord
): Record<string, string> {
  const cleanSourceUrl = sourceRecord?.url ? cleanBaseUrl(sourceRecord.url) : '';
  const fallbackReferer = cleanSourceUrl || book.bookUrl || '';
  const base: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    ...(fallbackReferer ? { Referer: fallbackReferer } : {}),
  };
  if (!sourceRecord) return base;
  const raw = parseRawLegadoSource(sourceRecord);
  if (!raw?.header) return base;
  return mergeHeadersCaseInsensitive(base, parseSourceHeaders(raw.header, cleanSourceUrl));
}

export function BookCover({
  book,
  sourceRecord,
  variant,
  showTypeTag = false,
}: {
  book: Book;
  sourceRecord?: BookSourceRecord;
  variant: 'grid' | 'list';
  showTypeTag?: boolean;
}) {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const hasRealCover = Boolean(book.coverUrl && failedUri !== book.coverUrl);

  const headers = useMemo(
    () => (hasRealCover ? buildCoverHeaders(book, sourceRecord) : undefined),
    [hasRealCover, book, sourceRecord]
  );

  const isComic = book.bookType === 'comic';
  const badgeLabel = isComic ? '漫画' : book.origin === 'local' ? '本地' : '小说';
  const badgeColor = isComic
    ? 'rgba(255, 107, 0, 0.88)'
    : book.origin === 'local'
      ? 'rgba(0, 0, 0, 0.56)'
      : 'rgba(0, 122, 255, 0.85)';

  if (variant === 'list') {
    return (
      <View style={[styles.listCover, { backgroundColor: book.coverColor }]}>
        {hasRealCover && book.coverUrl ? (
          <Image
            source={{ uri: book.coverUrl, headers }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={150}
            onError={() => setFailedUri(book.coverUrl)}
          />
        ) : (
          <Text style={styles.listCoverTitle} numberOfLines={2}>
            {book.title}
          </Text>
        )}
      </View>
    );
  }

  return (
    <View style={styles.coverShadowWrap}>
      <View style={[styles.coverBox, { backgroundColor: book.coverColor }]}>
        {hasRealCover && book.coverUrl ? (
          <Image
            source={{ uri: book.coverUrl, headers }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={150}
            onError={() => setFailedUri(book.coverUrl)}
          />
        ) : (
          <View style={styles.coverFallbackInner}>
            <View style={styles.coverLine} />
            <Text style={styles.coverTitle} numberOfLines={3}>
              {book.title}
            </Text>
            <Text style={styles.coverAuthor} numberOfLines={1}>
              {book.author}
            </Text>
          </View>
        )}

        {(showTypeTag || book.origin === 'local') && (
          <View style={[styles.typeBadge, { backgroundColor: badgeColor }]}>
            <Text style={styles.typeBadgeText}>{badgeLabel}</Text>
          </View>
        )}

        {book.unreadCount > 0 && (
          <View style={styles.unreadBadge}>
            <Text style={styles.unreadBadgeText}>{book.unreadCount}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  coverShadowWrap: {
    aspectRatio: 0.72,
    borderRadius: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 3,
  },
  coverBox: {
    flex: 1,
    borderRadius: 12,
    overflow: 'hidden',
  },
  coverFallbackInner: {
    flex: 1,
    padding: 10,
    justifyContent: 'space-between',
  },
  coverLine: { height: 1, backgroundColor: 'rgba(255,255,255,0.22)' },
  coverTitle: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', lineHeight: 18 },
  coverAuthor: { color: 'rgba(255,255,255,0.75)', fontSize: 11 },
  typeBadge: {
    position: 'absolute',
    top: 6,
    left: 6,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  typeBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  unreadBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FF3B30',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  unreadBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  listCover: {
    width: 48,
    height: 66,
    borderRadius: 8,
    overflow: 'hidden',
    padding: 6,
    justifyContent: 'flex-end',
  },
  listCoverTitle: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
});
