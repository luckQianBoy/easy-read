import { Image } from 'expo-image';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getSplashPeriod, type SplashDayPeriod } from '@/utils/splashTime';

const DAY_SPLASH_IMAGE = require('../../assets/images/splash-light.png');
const NIGHT_SPLASH_IMAGE = require('../../assets/images/splash-dark.png');

const MIN_DISPLAY_MS = 2400;
const FADE_OUT_MS = 450;
const NATIVE_SPLASH_FALLBACK_MS = 1500;

const SCRIM_OPACITIES = [0.04, 0.14, 0.28, 0.46, 0.64, 0.8];

interface LaunchSplashOverlayProps {
  ready: boolean;
  onFinish: () => void;
}

export function LaunchSplashOverlay({ ready, onFinish }: LaunchSplashOverlayProps) {
  const insets = useSafeAreaInsets();
  const [period] = useState<SplashDayPeriod>(() => getSplashPeriod());
  const isNight = period === 'night';

  const containerOpacity = useSharedValue(1);
  const imageScale = useSharedValue(1.04);
  const textOpacity = useSharedValue(0);
  const textTranslateY = useSharedValue(12);

  const nativeHiddenRef = useRef(false);
  const dismissingRef = useRef(false);
  const mountedAtRef = useRef<number | null>(null);

  const hideNativeSplashOnce = useCallback(() => {
    if (nativeHiddenRef.current) return;
    nativeHiddenRef.current = true;
    void SplashScreen.hideAsync().catch(() => undefined);
  }, []);

  const beginDismiss = useCallback(() => {
    if (dismissingRef.current) return;
    dismissingRef.current = true;
    hideNativeSplashOnce();
    containerOpacity.set(
      withTiming(
        0,
        {
          duration: FADE_OUT_MS,
          easing: Easing.out(Easing.cubic),
        },
        (finished) => {
          if (finished) {
            runOnJS(onFinish)();
          }
        }
      )
    );
  }, [containerOpacity, hideNativeSplashOnce, onFinish]);

  useEffect(() => {
    mountedAtRef.current = Date.now();
    imageScale.set(
      withTiming(1, {
        duration: 2500,
        easing: Easing.out(Easing.cubic),
      })
    );
    textOpacity.set(
      withDelay(
        140,
        withTiming(1, {
          duration: 560,
          easing: Easing.out(Easing.quad),
        })
      )
    );
    textTranslateY.set(
      withDelay(
        140,
        withTiming(0, {
          duration: 560,
          easing: Easing.out(Easing.cubic),
        })
      )
    );

    // Release the native splash even if the image view never reports a display event.
    const nativeFallback = setTimeout(hideNativeSplashOnce, NATIVE_SPLASH_FALLBACK_MS);
    return () => clearTimeout(nativeFallback);
  }, [hideNativeSplashOnce, imageScale, textOpacity, textTranslateY]);

  useEffect(() => {
    if (!ready) return;
    const elapsed = Date.now() - (mountedAtRef.current ?? Date.now());
    const remaining = Math.max(0, MIN_DISPLAY_MS - elapsed);
    const timer = setTimeout(beginDismiss, remaining);
    return () => clearTimeout(timer);
  }, [ready, beginDismiss]);

  const containerStyle = useAnimatedStyle(() => ({
    opacity: containerOpacity.get(),
  }));

  const imageAnimStyle = useAnimatedStyle(() => ({
    transform: [{ scale: imageScale.get() }],
  }));

  const textAnimStyle = useAnimatedStyle(() => ({
    opacity: textOpacity.get(),
    transform: [{ translateY: textTranslateY.get() }],
  }));

  const scrimRgb = isNight ? '10, 14, 34' : '28, 22, 16';

  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        styles.overlay,
        { backgroundColor: isNight ? '#11162B' : '#FAF7EE' },
        containerStyle,
      ]}>
      <Pressable
        style={styles.pressArea}
        onPress={() => {
          if (ready) beginDismiss();
        }}>
        <Animated.View style={[StyleSheet.absoluteFill, imageAnimStyle]}>
          <Image
            source={isNight ? NIGHT_SPLASH_IMAGE : DAY_SPLASH_IMAGE}
            contentFit="cover"
            transition={0}
            style={StyleSheet.absoluteFill}
            onDisplay={hideNativeSplashOnce}
            onError={hideNativeSplashOnce}
          />
        </Animated.View>

        {/* Smooth atmospheric bottom vignette for legible golden typography */}
        <View pointerEvents="none" style={styles.scrimWrap}>
          {SCRIM_OPACITIES.map((alpha, idx) => (
            <View
              key={idx}
              style={[styles.scrimBand, { backgroundColor: `rgba(${scrimRgb}, ${alpha})` }]}
            />
          ))}
        </View>

        <Animated.View
          pointerEvents="none"
          style={[
            styles.captionBlock,
            { paddingBottom: Math.max(insets.bottom, 16) + 36 },
            textAnimStyle,
          ]}>
          <View style={styles.dividerRow}>
            <View style={styles.dividerLine} />
            <Text style={styles.dividerStar}>✦</Text>
            <View style={styles.dividerLine} />
          </View>
          <Text style={styles.motto}>相信的心就是你的魔法</Text>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    zIndex: 9999,
  },
  pressArea: {
    flex: 1,
  },
  scrimWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 190,
    flexDirection: 'column',
  },
  scrimBand: {
    flex: 1,
  },
  captionBlock: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 0,
    alignItems: 'center',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
    width: 148,
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(247, 227, 168, 0.6)',
  },
  dividerStar: {
    color: '#F7E3A8',
    fontSize: 10,
  },
  motto: {
    color: '#FFF8E6',
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: 3.5,
    paddingLeft: 3.5,
    textShadowColor: 'rgba(255, 214, 120, 0.55)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 10,
  },
});
