import { Platform } from 'react-native';

export interface DesktopPalette {
  isDark: boolean;
  bg: string;
  sidebarBg: string;
  cardBg: string;
  cardHover: string;
  subCardBg: string;
  border: string;
  text: string;
  subText: string;
  accent: string;
  accentSoft: string;
  danger: string;
  success: string;
  warning: string;
}

export function getDesktopPalette(isDark: boolean): DesktopPalette {
  if (isDark) {
    return {
      isDark: true,
      bg: '#0E1014',
      sidebarBg: '#14171F',
      cardBg: '#191D26',
      cardHover: '#222836',
      subCardBg: '#232836',
      border: '#2A3040',
      text: '#F2F4F8',
      subText: '#94A0B8',
      accent: '#3B82F6',
      accentSoft: 'rgba(59, 130, 246, 0.16)',
      danger: '#EF4444',
      success: '#22C55E',
      warning: '#F59E0B',
    };
  }
  return {
    isDark: false,
    bg: '#F4F6FA',
    sidebarBg: '#EBEEF5',
    cardBg: '#FFFFFF',
    cardHover: '#F8FAFC',
    subCardBg: '#EEF2F7',
    border: '#DFE4EE',
    text: '#141923',
    subText: '#5F6C84',
    accent: '#2563EB',
    accentSoft: 'rgba(37, 99, 235, 0.11)',
    danger: '#DC2626',
    success: '#16A34A',
    warning: '#D97706',
  };
}

export const DESKTOP_UI_FONT =
  '"Microsoft YaHei UI", "Segoe UI", "PingFang SC", system-ui, -apple-system, sans-serif';

export const DESKTOP_READER_FONT =
  '"Microsoft YaHei UI", "Noto Serif SC", "PingFang SC", Georgia, serif';

let desktopCssInjected = false;

/**
 * Injects clean desktop scrollbars, selection styling, and crisp font smoothing on Windows Web/Electron.
 */
export function injectDesktopGlobalStyles(): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || desktopCssInjected) return;
  desktopCssInjected = true;
  const style = document.createElement('style');
  style.id = 'easyread-desktop-styles';
  style.textContent = `
    html, body, #root {
      height: 100%;
      width: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      font-family: ${DESKTOP_UI_FONT};
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }
    [data-crisp-scroll="true"] {
      transform: none !important;
      will-change: auto !important;
      overscroll-behavior: contain;
      scroll-behavior: auto;
    }
    * {
      box-sizing: border-box;
    }
    ::-webkit-scrollbar {
      width: 7px;
      height: 7px;
    }
    ::-webkit-scrollbar-track {
      background: transparent;
    }
    ::-webkit-scrollbar-thumb {
      background: rgba(140, 150, 170, 0.32);
      border-radius: 999px;
    }
    ::-webkit-scrollbar-thumb:hover {
      background: rgba(140, 150, 170, 0.56);
    }
  `;
  document.head.appendChild(style);
}
