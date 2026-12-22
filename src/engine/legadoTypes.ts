import type { BookType } from '@/types/models';

export interface LegadoSearchRule {
  bookList?: string;
  name?: string;
  author?: string;
  bookUrl?: string;
  coverUrl?: string;
  intro?: string;
  kind?: string;
  lastChapter?: string;
  wordCount?: string;
  checkKeyWord?: string;
}

export interface LegadoBookInfoRule {
  init?: string;
  name?: string;
  author?: string;
  intro?: string;
  kind?: string;
  lastChapter?: string;
  coverUrl?: string;
  tocUrl?: string;
  wordCount?: string;
}

export interface LegadoTocRule {
  chapterList?: string;
  chapterName?: string;
  chapterUrl?: string;
  nextTocUrl?: string;
}

export interface LegadoContentRule {
  content?: string;
  nextContentUrl?: string;
  replaceRegex?: string;
}

export interface LegadoBookSource {
  bookSourceName: string;
  bookSourceUrl: string;
  bookSourceGroup?: string;
  bookSourceType?: number;
  header?: string;
  searchUrl?: string;
  enabledExplore?: boolean;
  exploreUrl?: string;
  ruleSearch?: LegadoSearchRule;
  ruleExplore?: LegadoSearchRule;
  ruleBookInfo?: LegadoBookInfoRule;
  ruleToc?: LegadoTocRule;
  ruleContent?: LegadoContentRule;
}

export interface SearchBookCandidate {
  sourceId: string;
  sourceName: string;
  bookType: BookType;
  title: string;
  author: string;
  bookUrl: string;
  coverUrl: string | null;
  intro: string;
  latestChapter: string;
  kind: string;
  latencyMs: number;
}

export interface AggregatedSearchBook {
  key: string;
  title: string;
  author: string;
  bookType: BookType;
  coverUrl: string | null;
  intro: string;
  latestChapter: string;
  kind: string;
  candidates: SearchBookCandidate[];
}

export interface TocEntry {
  title: string;
  url: string;
}

export interface SourceDebugLog {
  timeMs: number;
  level: 'info' | 'ok' | 'warn' | 'error';
  message: string;
}
