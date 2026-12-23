import type { SearchBookCandidate } from '@/engine/legadoTypes';
import type { BookType } from '@/types/models';

export type DiscoverBookItem = SearchBookCandidate;

export interface DiscoverEntry {
  id: string;
  title: string;
  kind: 'legado_url' | 'legado_ranking_link' | 'venera_explore' | 'venera_category' | 'venera_ranking';
  /** Legado explore URL template (supports `{{page}}`, `<p1,pN>`, JSON options) */
  url?: string;
  /** Venera explore[] index */
  veneraExploreIndex?: number;
  /** Venera category name */
  veneraCategory?: string;
  /** Venera category param */
  veneraParam?: string | null;
  /** Venera ranking option value */
  veneraRankingOption?: string;
}

export interface DiscoverOptionChoice {
  value: string;
  label: string;
}

export interface DiscoverOptionGroup {
  id: string;
  options: DiscoverOptionChoice[];
  defaultValue: string;
  showWhen?: string[];
  notShowWhen?: string[];
}

export interface DiscoverCategoryGroup {
  title: string;
  entries: DiscoverEntry[];
}

export interface DiscoverCapabilities {
  sourceId: string;
  sourceName: string;
  bookType: BookType;
  engine: 'venera' | 'legado';
  featuredEntries: DiscoverEntry[];
  rankEntries: DiscoverEntry[];
  categoryGroups: DiscoverCategoryGroup[];
  categoryOptions: DiscoverOptionGroup[];
  summary: string;
  hasDedicatedExploreRule?: boolean;
  hasDynamicCategories?: boolean;
  hasAny: boolean;
}

export interface DiscoverSection {
  id: string;
  title: string;
  items: DiscoverBookItem[];
}

export interface DiscoverFeedResult {
  sections?: DiscoverSection[];
  items: DiscoverBookItem[];
  hasMore: boolean;
  nextPageUrl?: string;
  rankingEntry?: DiscoverEntry;
  maxPage?: number;
  latencyMs: number;
}
