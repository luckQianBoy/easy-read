import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { DesktopApp } from '@/desktop/DesktopApp';
import { useDesktopShortcutsStore } from '@/desktop/desktopShortcuts';
import { injectDesktopGlobalStyles } from '@/desktop/desktopTheme';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import { installDesktopFetchBridge } from '@/utils/desktopBridge';

installDesktopFetchBridge();
injectDesktopGlobalStyles();

/**
 * Web & Windows Electron isolated entry point.
 * iOS and Android continue using `src/app/_layout.tsx` untouched, so mobile bundles
 * never import or execute any desktop UI code.
 */
export default function DesktopRootLayout() {
  const bootstrapLibrary = useLibraryStore((s) => s.bootstrap);
  const hydrateReader = useReaderStore((s) => s.hydrate);
  const hydrateShortcuts = useDesktopShortcutsStore((s) => s.hydrate);
  const ready = useLibraryStore((s) => s.ready);

  useEffect(() => {
    void Promise.all([bootstrapLibrary(), hydrateReader(), hydrateShortcuts()]);
  }, [bootstrapLibrary, hydrateReader, hydrateShortcuts]);

  if (!ready) {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color="#3B82F6" />
        <Text style={styles.splashTitle}>闪耀之书 · 桌面版</Text>
        <Text style={styles.splashSub}>正在加载本地书架与书源配置...</Text>
      </View>
    );
  }

  return <DesktopApp />;
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: '#F4F6FA',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  splashTitle: {
    color: '#141923',
    fontSize: 18,
    fontWeight: '700',
  },
  splashSub: {
    color: '#5F6C84',
    fontSize: 13,
  },
});
