import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { LaunchSplashOverlay } from '@/components/LaunchSplashOverlay';
import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import { installDesktopFetchBridge } from '@/utils/desktopBridge';
import { applyDefaultAppOrientation } from '@/utils/orientation';
import { isViewControllerStatusBarSupported } from '../../modules/easy-now-playing';

installDesktopFetchBridge();

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const bootstrapLibrary = useLibraryStore((s) => s.bootstrap);
  const hydrateReader = useReaderStore((s) => s.hydrate);
  const ready = useLibraryStore((s) => s.ready);
  const [showLaunchSplash, setShowLaunchSplash] = useState(true);

  useEffect(() => {
    void applyDefaultAppOrientation();
    void Promise.all([bootstrapLibrary(), hydrateReader()]);
  }, [bootstrapLibrary, hydrateReader]);

  if (!ready) {
    return null;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
        <StatusBar style={colorScheme === 'dark' ? 'light' : 'dark'} />
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="history" options={{ headerShown: false }} />
          <Stack.Screen name="stats" options={{ headerShown: false }} />
          <Stack.Screen
            name="reader/[id]"
            options={{
              headerShown: false,
              animation: 'fade',
              gestureEnabled: true,
              autoHideHomeIndicator: true,
              ...(isViewControllerStatusBarSupported
                ? { statusBarHidden: true, statusBarAnimation: 'fade' as const }
                : {}),
            }}
          />
        </Stack>
      </ThemeProvider>
      {showLaunchSplash && (
        <LaunchSplashOverlay ready={ready} onFinish={() => setShowLaunchSplash(false)} />
      )}
    </GestureHandlerRootView>
  );
}
