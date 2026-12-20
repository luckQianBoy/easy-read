import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { useLibraryStore } from '@/store/useLibraryStore';
import { useReaderStore } from '@/store/useReaderStore';
import { applyScreenOrientation } from '@/utils/orientation';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const bootstrapLibrary = useLibraryStore((s) => s.bootstrap);
  const hydrateReader = useReaderStore((s) => s.hydrate);
  const ready = useLibraryStore((s) => s.ready);

  useEffect(() => {
    void applyScreenOrientation('portrait');
    Promise.all([bootstrapLibrary(), hydrateReader()]).finally(() => {
      void SplashScreen.hideAsync();
    });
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
          <Stack.Screen
            name="reader/[id]"
            options={{
              headerShown: false,
              animation: 'fade',
              gestureEnabled: true,
              autoHideHomeIndicator: true,
            }}
          />
        </Stack>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
