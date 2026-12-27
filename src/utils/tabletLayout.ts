export type ReaderTapZone = 'prev' | 'center' | 'next';

export const TABLET_BREAKPOINT = 600;
export const MAX_TABLET_TURN_EDGE_PX = 150;
export const TURN_EDGE_RATIO = 0.24;
export const MAX_NOVEL_COLUMN_WIDTH = 720;
export const MIN_TABLET_READER_PADDING = 36;
export const MAX_COMIC_VERTICAL_WIDTH = 760;

/**
 * Returns true when the viewport's shortest side meets the tablet breakpoint (600dp).
 */
export function isTabletViewport(width: number, height: number): boolean {
  return Math.min(width, height) >= TABLET_BREAKPOINT;
}

/**
 * Computes the horizontal tap zone (prev / center HUD / next) for paged readers.
 * On phones, left/right turn strips are 24% each (52% center HUD zone).
 * On tablets, left/right turn strips are capped at 150dp so the center HUD trigger area
 * stays broad and effortless to tap instead of shrinking into a narrow band.
 */
export function getReaderTapZone(x: number, width: number): ReaderTapZone {
  if (!Number.isFinite(width) || width <= 0) return 'center';
  const clampedX = Math.max(0, Math.min(width, x));
  const edgeWidth = Math.min(width * TURN_EDGE_RATIO, MAX_TABLET_TURN_EDGE_PX);
  if (clampedX < edgeWidth) return 'prev';
  if (clampedX > width - edgeWidth) return 'next';
  return 'center';
}

/**
 * Computes comfortable horizontal reading padding for novels.
 * Preserves user padding on phones and centers a comfortable reading column on wide tablets.
 */
export function getReaderHorizontalPadding(stageWidth: number, basePadding: number): number {
  if (!Number.isFinite(stageWidth) || stageWidth < TABLET_BREAKPOINT) {
    return basePadding;
  }
  const minPadding = Math.max(basePadding, MIN_TABLET_READER_PADDING);
  const centeredPadding = Math.round((stageWidth - MAX_NOVEL_COLUMN_WIDTH) / 2);
  return Math.max(minPadding, centeredPadding);
}

/**
 * Computes vertical comic column width so wide tablets do not stretch single manga pages
 * to extreme heights, while preserving full-width reading on phones.
 */
export function getComicVerticalPanelWidth(stageWidth: number): number {
  if (!Number.isFinite(stageWidth) || stageWidth <= 0) return 360;
  if (stageWidth < 700) return stageWidth;
  return Math.min(stageWidth, MAX_COMIC_VERTICAL_WIDTH);
}

/**
 * Computes responsive grid column count for Bookshelf and Discover cover grids.
 */
export function getResponsiveGridColumns(screenWidth: number): number {
  if (screenWidth >= 1160) return 6;
  if (screenWidth >= 880) return 5;
  if (screenWidth >= TABLET_BREAKPOINT) return 4;
  return 3;
}

/**
 * Computes exact card width for a multi-column grid with uniform gaps.
 */
export function getResponsiveGridCardWidth(
  screenWidth: number,
  columns: number,
  horizontalPadding: number,
  gap: number
): number {
  const safeCols = Math.max(1, columns);
  const available = Math.max(120, screenWidth - horizontalPadding * 2 - gap * (safeCols - 1));
  return Math.floor(available / safeCols);
}
