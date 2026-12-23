import {
  Canvas,
  Fill,
  ImageShader,
  makeImageFromView,
  Shader,
  Skia,
  type SkImage,
} from '@shopify/react-native-skia';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import type { ReaderThemeConfig } from '@/constants/reader-themes';
import type { ReaderPage, TtsSegment } from '@/parsers/paginator';

const PAGE_CURL_SKSL = `
uniform shader curPage;
uniform shader nextPage;
uniform shader prevPage;
uniform float2 resolution;
uniform float2 pointer;
uniform float2 origin;
uniform float radius;
uniform float3 paperTint;
uniform float modeDir; // >= 0: forward (cur -> next), < 0: backward (prev -> cur)

bool inBounds(float2 pt) {
  return pt.x >= 0.0 && pt.x <= resolution.x && pt.y >= 0.0 && pt.y <= resolution.y;
}

half4 sampleFront(float2 pt) {
  return modeDir >= 0.0 ? curPage.eval(pt) : prevPage.eval(pt);
}

half4 sampleBack(float2 pt) {
  return modeDir >= 0.0 ? nextPage.eval(pt) : curPage.eval(pt);
}

half4 main(float2 fragCoord) {
  float2 v = origin - pointer;
  float dist = length(v);
  if (dist < 0.5) {
    return sampleFront(fragCoord);
  }

  float2 dir = v / dist;
  float r = max(12.0, radius);
  float pi = 3.14159265;

  float dAxis = dot(fragCoord - pointer, dir);

  // Region 1: Past the outer edge of the cylinder -> reveal underlying page with soft shadow
  if (dAxis > r) {
    half4 under = sampleBack(fragCoord);
    float shadowDist = dAxis - r;
    float shadow = 1.0 - 0.32 * exp(-shadowDist / 16.0);
    return half4(under.rgb * shadow, 1.0);
  }

  // Region 2: Directly on the curved 3D paper cylinder [0 .. r]
  if (dAxis >= 0.0) {
    float theta = asin(clamp(dAxis / r, 0.0, 1.0));

    float arcBack = (pi - theta) * r;
    float2 pBack = fragCoord + dir * (arcBack - dAxis);
    if (inBounds(pBack)) {
      half4 sBack = sampleFront(pBack);
      float light = 0.85 + 0.19 * cos(theta);
      float3 backRgb = mix(paperTint, float3(sBack.rgb), 0.22) * light;
      return half4(clamp(backRgb, 0.0, 1.0), 1.0);
    }

    float arcFront = theta * r;
    float2 pFront = fragCoord + dir * (arcFront - dAxis);
    if (inBounds(pFront)) {
      half4 sFront = sampleFront(pFront);
      float light = 0.83 + 0.17 * cos(theta);
      return half4(clamp(sFront.rgb * light, 0.0, 1.0), 1.0);
    }

    half4 under = sampleBack(fragCoord);
    float shadow = 0.72 + 0.28 * (dAxis / r);
    return half4(under.rgb * shadow, 1.0);
  }

  // Region 3: Spine side of the cylinder (dAxis < 0)
  float2 pBackFlat = fragCoord + dir * (pi * r - 2.0 * dAxis);
  if (inBounds(pBackFlat)) {
    half4 sBack = sampleFront(pBackFlat);
    float crease = 0.90 + 0.10 * smoothstep(-28.0, 0.0, dAxis);
    float3 backRgb = mix(paperTint, float3(sBack.rgb), 0.22) * crease;
    return half4(clamp(backRgb, 0.0, 1.0), 1.0);
  }

  half4 front = sampleFront(fragCoord);
  float overshootX = max(0.0, max(-pBackFlat.x, pBackFlat.x - resolution.x));
  float overshootY = max(0.0, max(-pBackFlat.y, pBackFlat.y - resolution.y));
  float edgeDist = length(float2(overshootX, overshootY)) * 0.5;
  float flapShadow = 1.0 - 0.18 * exp(-edgeDist / 10.0);
  return half4(front.rgb * flapShadow, 1.0);
}
`;

let cachedCurlEffect: ReturnType<typeof Skia.RuntimeEffect.Make> | null | undefined;

function getCurlRuntimeEffect() {
  if (Platform.OS === 'web') return null;
  if (cachedCurlEffect === undefined) {
    try {
      cachedCurlEffect = Skia.RuntimeEffect.Make(PAGE_CURL_SKSL);
    } catch {
      cachedCurlEffect = null;
    }
  }
  return cachedCurlEffect;
}

export function isSkiaPageCurlSupported(): boolean {
  return getCurlRuntimeEffect() != null;
}

function getPaperBackRgb(theme: ReaderThemeConfig): [number, number, number] {
  switch (theme.id) {
    case 'sepia':
      return [0.905, 0.855, 0.725];
    case 'green':
      return [0.79, 0.875, 0.77];
    case 'dark':
      return [0.135, 0.135, 0.15];
    case 'light':
    default:
      return [0.935, 0.935, 0.945];
  }
}

function StaticPageSheet({
  page,
  theme,
  fontSize,
  lineHeight,
  horizontalPadding,
  width,
  height,
  ttsHighlight,
}: {
  page: ReaderPage;
  theme: ReaderThemeConfig;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  width: number;
  height: number;
  ttsHighlight?: TtsSegment | null;
}) {
  const linePx = Math.round(fontSize * lineHeight);
  const paraGapPx = page.paraGapPx;
  return (
    <View
      style={[
        styles.sheet,
        {
          width,
          height,
          backgroundColor: theme.background,
          paddingHorizontal: horizontalPadding,
        },
      ]}>
      {page.isFirstPageOfChapter && (
        <Text
          style={[
            styles.chapterTitle,
            {
              color: theme.text,
              fontSize: fontSize + 5,
              lineHeight: Math.round((fontSize + 5) * 1.4),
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
          <Text
            key={index}
            style={[
              styles.bodyParagraph,
              {
                color: theme.text,
                fontSize,
                lineHeight: linePx,
                marginTop: index > 0 ? paraGapPx : 0,
              },
            ]}>
            {isHit && end > start ? (
              <>
                {block.text.slice(0, start)}
                <Text style={{ backgroundColor: theme.ttsHighlight }}>
                  {block.text.slice(start, end)}
                </Text>
                {block.text.slice(end)}
              </>
            ) : (
              block.text
            )}
          </Text>
        );
      })}
    </View>
  );
}

export interface SkiaPageCurlStageProps {
  theme: ReaderThemeConfig;
  fontSize: number;
  lineHeight: number;
  horizontalPadding: number;
  width: number;
  height: number;
  chapterTitle: string;
  currentPage: ReaderPage;
  prevPage: ReaderPage | null;
  nextPage: ReaderPage | null;
  hasPrevChapter: boolean;
  hasNextChapter: boolean;
  hudOpen: boolean;
  ttsHighlight?: TtsSegment | null;
  onNextPage: (steps?: number) => void;
  onPrevPage: (steps?: number) => void;
  onToggleHud: () => void;
}

export function SkiaPageCurlStage(props: SkiaPageCurlStageProps) {
  const {
    theme,
    fontSize,
    lineHeight,
    horizontalPadding,
    width,
    height,
    chapterTitle,
    currentPage,
    prevPage,
    nextPage,
    hasPrevChapter,
    hasNextChapter,
    hudOpen,
    ttsHighlight,
    onNextPage,
    onPrevPage,
    onToggleHud,
  } = props;

  const effect = getCurlRuntimeEffect();
  const radius = Math.max(36, Math.min(62, Math.min(width, height) * 0.13));
  const fullyOffLeftX = -radius * 3.0;
  const paperTint = useMemo(() => getPaperBackRgb(theme), [theme]);

  const currentViewRef = useRef<ComponentRef<typeof View>>(null);
  const nextViewRef = useRef<ComponentRef<typeof View>>(null);
  const prevViewRef = useRef<ComponentRef<typeof View>>(null);

  const [snapshots, setSnapshots] = useState<{
    current: SkImage | null;
    currentKey: string;
    next: SkImage | null;
    nextKey: string;
    prev: SkImage | null;
    prevKey: string;
  }>({
    current: null,
    currentKey: '',
    next: null,
    nextKey: '',
    prev: null,
    prevKey: '',
  });

  const lastTurnDirSV = useSharedValue(0); // 0 = none, 1 = next, -1 = prev
  const styleSig = `${theme.id}:${fontSize}:${lineHeight}:${width}:${height}`;
  const curPageKey = `${chapterTitle}::${currentPage.pageIndex}::${styleSig}`;
  const nextPageKey = nextPage ? `${nextPage.chapterTitle}::${nextPage.pageIndex}::${styleSig}` : '';
  const prevPageKey = prevPage ? `${prevPage.chapterTitle}::${prevPage.pageIndex}::${styleSig}` : '';
  const captureGenRef = useRef(0);

  const pointerX = useSharedValue(width);
  const pointerY = useSharedValue(height * 0.72);
  const originX = useSharedValue(width);
  const originY = useSharedValue(height * 0.72);
  const canvasOpacity = useSharedValue(0);
  const isAnimating = useSharedValue(false);
  const activeDirSV = useSharedValue(0); // 0 = idle, 1 = next, -1 = prev
  const modeDirSV = useSharedValue(1); // 1 = forward, -1 = backward

  const captureView = (
    ref: React.RefObject<ComponentRef<typeof View> | null>
  ): Promise<SkImage | null> => {
    if (!ref.current) return Promise.resolve(null);
    return makeImageFromView(
      ref as unknown as React.RefObject<React.Component<unknown, unknown> | null>
    ).catch(() => null);
  };

  const captureSnapshots = useCallback(async () => {
    const gen = ++captureGenRef.current;
    const dir = lastTurnDirSV.get();
    lastTurnDirSV.set(0);

    // Check if we can safely reuse already-verified textures without showing stale pages
    let reused = false;
    setSnapshots((prev) => {
      if (dir === 1 && prev.next && prev.nextKey === curPageKey) {
        reused = true;
        return {
          prev: prev.current,
          prevKey: prev.currentKey,
          current: prev.next,
          currentKey: prev.nextKey,
          next: null,
          nextKey: '',
        };
      }
      if (dir === -1 && prev.prev && prev.prevKey === curPageKey) {
        reused = true;
        return {
          next: prev.current,
          nextKey: prev.currentKey,
          current: prev.prev,
          currentKey: prev.prevKey,
          prev: null,
          prevKey: '',
        };
      }
      return prev;
    });

    if (reused) {
      if (dir === 1 && nextPage) {
        const newNext = await captureView(nextViewRef);
        if (captureGenRef.current !== gen) return;
        setSnapshots((prev) =>
          prev.currentKey === curPageKey ? { ...prev, next: newNext, nextKey: nextPageKey } : prev
        );
      } else if (dir === -1 && prevPage) {
        const newPrev = await captureView(prevViewRef);
        if (captureGenRef.current !== gen) return;
        setSnapshots((prev) =>
          prev.currentKey === curPageKey ? { ...prev, prev: newPrev, prevKey: prevPageKey } : prev
        );
      }
      return;
    }

    // Full capture (initial mount, style change, or after rapid tapping skipped intermediate pages)
    const [curImg, nxtImg, prvImg] = await Promise.all([
      captureView(currentViewRef),
      nextPage ? captureView(nextViewRef) : Promise.resolve(null),
      prevPage ? captureView(prevViewRef) : Promise.resolve(null),
    ]);
    if (captureGenRef.current !== gen) return;
    setSnapshots({
      current: curImg,
      currentKey: curImg ? curPageKey : '',
      next: nxtImg,
      nextKey: nxtImg ? nextPageKey : '',
      prev: prvImg,
      prevKey: prvImg ? prevPageKey : '',
    });
  }, [curPageKey, nextPage, nextPageKey, prevPage, prevPageKey, lastTurnDirSV]);

  // Strict 2-frame handoff so iOS Fabric has 100% painted the new native page before Canvas hides,
  // followed by a 1-frame-later snapshot refresh so textures never swap on the hide frame.
  useEffect(() => {
    let cancelled = false;
    let raf2: number | null = null;
    let raf3: number | null = null;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (cancelled) return;
        canvasOpacity.set(0);
        isAnimating.set(false);
        activeDirSV.set(0);
        raf3 = requestAnimationFrame(() => {
          if (cancelled) return;
          void captureSnapshots();
        });
      });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (raf2 != null) cancelAnimationFrame(raf2);
      if (raf3 != null) cancelAnimationFrame(raf3);
    };
  }, [
    captureSnapshots,
    chapterTitle,
    currentPage.pageIndex,
    styleSig,
    canvasOpacity,
    isAnimating,
    activeDirSV,
  ]);

  const finishTurn = (dir: 'next' | 'prev', steps = 1) => {
    lastTurnDirSV.set(steps === 1 ? (dir === 'next' ? 1 : -1) : 0);
    if (dir === 'next') onNextPage(steps);
    else onPrevPage(steps);
  };

  const cancelTurn = () => {
    canvasOpacity.set(0);
    isAnimating.set(false);
    activeDirSV.set(0);
  };

  const hasNextTex = Boolean(
    snapshots.current &&
      snapshots.next &&
      snapshots.currentKey === curPageKey &&
      snapshots.nextKey === nextPageKey
  );
  const hasPrevTex = Boolean(
    snapshots.current &&
      snapshots.prev &&
      snapshots.currentKey === curPageKey &&
      snapshots.prevKey === prevPageKey
  );

  const triggerProgrammaticTurn = (dir: 'next' | 'prev', tapY?: number) => {
    // Interruptible rapid-tap: commit the in-flight page AND count this tap (2 pages on same-dir tap)
    // so rapid tapping never drops a tap or halves turn speed!
    if (isAnimating.get()) {
      cancelAnimation(pointerX);
      cancelAnimation(pointerY);
      const inFlightDir = activeDirSV.get();
      isAnimating.set(false);
      activeDirSV.set(0);
      if (inFlightDir === 1) {
        pointerY.set(originY.get());
        pointerX.set(fullyOffLeftX);
        if (dir === 'next') {
          // Keep canvasOpacity = 1 showing Page N+1 until React finishes painting Page N+2 underneath!
          finishTurn('next', 2);
        } else {
          // User tapped back while turning forward -> stay on current page cleanly
          canvasOpacity.set(0);
        }
      } else if (inFlightDir === -1) {
        pointerY.set(originY.get());
        pointerX.set(width);
        if (dir === 'prev') {
          // Keep canvasOpacity = 1 showing Page N-1 until React finishes painting Page N-2 underneath!
          finishTurn('prev', 2);
        } else {
          canvasOpacity.set(0);
        }
      }
      return;
    }

    if (dir === 'next' && !nextPage && !hasNextChapter) {
      onNextPage(1);
      return;
    }
    if (dir === 'prev' && !prevPage && !hasPrevChapter) {
      onPrevPage(1);
      return;
    }

    const canCurlNext = dir === 'next' && hasNextTex;
    const canCurlPrev = dir === 'prev' && hasPrevTex;
    if (!canCurlNext && !canCurlPrev) {
      finishTurn(dir, 1);
      return;
    }

    isAnimating.set(true);
    const y = Math.min(height * 0.85, Math.max(height * 0.18, tapY ?? height * 0.76));

    if (dir === 'next') {
      activeDirSV.set(1);
      modeDirSV.set(1);
      originX.set(width);
      originY.set(y);
      pointerX.set(width - 1);
      pointerY.set(y);
      canvasOpacity.set(1);
      pointerX.set(
        withTiming(
          fullyOffLeftX,
          { duration: 170, easing: Easing.out(Easing.quad) },
          (ok) => {
            if (ok) runOnJS(finishTurn)('next', 1);
          }
        )
      );
    } else {
      activeDirSV.set(-1);
      modeDirSV.set(-1);
      originX.set(width);
      originY.set(y);
      pointerX.set(fullyOffLeftX * 0.55);
      pointerY.set(y);
      canvasOpacity.set(1);
      pointerX.set(
        withTiming(
          width,
          { duration: 165, easing: Easing.out(Easing.quad) },
          (ok) => {
            if (ok) runOnJS(finishTurn)('prev', 1);
          }
        )
      );
    }
  };

  const handleTapAt = (x: number, y: number) => {
    if (x >= width * 0.26 && x <= width * 0.74) {
      onToggleHud();
      return;
    }
    if (hudOpen) {
      onToggleHud();
      return;
    }
    if (x < width * 0.26) {
      triggerProgrammaticTurn('prev', y);
    } else {
      triggerProgrammaticTurn('next', y);
    }
  };

  const panGesture = Gesture.Pan()
    .activeOffsetX([-12, 12])
    .failOffsetY([-18, 18])
    .onUpdate((e) => {
      if (isAnimating.get()) return;

      if (activeDirSV.get() === 0) {
        if (e.translationX < -6 && hasNextTex) {
          activeDirSV.set(1);
          modeDirSV.set(1);
          originX.set(width);
          const startY = Math.min(height * 0.88, Math.max(height * 0.12, e.y));
          originY.set(startY);
          pointerX.set(width - 0.5);
          pointerY.set(startY);
          canvasOpacity.set(1);
        } else if (e.translationX > 6 && hasPrevTex) {
          activeDirSV.set(-1);
          modeDirSV.set(-1);
          originX.set(width);
          const startY = Math.min(height * 0.88, Math.max(height * 0.12, e.y));
          originY.set(startY);
          pointerX.set(-radius * 1.1);
          pointerY.set(startY);
          canvasOpacity.set(1);
        } else {
          return;
        }
      }

      const dir = activeDirSV.get();
      if (dir === 1) {
        const px = Math.min(width - 0.5, Math.max(fullyOffLeftX, width + e.translationX));
        // Keep curl strictly right-to-left with only subtle corner tilt proportional to horizontal pull
        const pulled = Math.max(0, width - px);
        const maxDy = Math.min(44, pulled * 0.16);
        const py = Math.min(
          height * 0.92,
          Math.max(
            height * 0.08,
            originY.get() + Math.max(-maxDy, Math.min(maxDy, e.translationY * 0.18))
          )
        );
        pointerX.set(px);
        pointerY.set(py);
      } else if (dir === -1) {
        const px = Math.min(width, Math.max(fullyOffLeftX, -radius * 1.1 + e.translationX));
        const unrolled = Math.max(0, px + radius);
        const maxDy = Math.min(32, unrolled * 0.12);
        const py = Math.min(
          height * 0.92,
          Math.max(
            height * 0.08,
            originY.get() + Math.max(-maxDy, Math.min(maxDy, e.translationY * 0.14))
          )
        );
        pointerX.set(px);
        pointerY.set(py);
      }
    })
    .onEnd((e, success) => {
      if (isAnimating.get()) return;
      const dir = activeDirSV.get();
      if (dir === 0) return;

      isAnimating.set(true);
      if (dir === 1) {
        const shouldCommit = success && (e.translationX < -width * 0.18 || e.velocityX < -500);
        if (shouldCommit) {
          pointerY.set(
            withTiming(originY.get(), { duration: 260, easing: Easing.out(Easing.cubic) })
          );
          pointerX.set(
            withTiming(
              fullyOffLeftX,
              { duration: 280, easing: Easing.out(Easing.cubic) },
              (ok) => {
                if (ok) runOnJS(finishTurn)('next');
              }
            )
          );
        } else {
          pointerY.set(
            withTiming(originY.get(), { duration: 220, easing: Easing.out(Easing.cubic) })
          );
          pointerX.set(
            withTiming(width, { duration: 220, easing: Easing.out(Easing.cubic) }, (ok) => {
              if (ok) runOnJS(cancelTurn)();
            })
          );
        }
      } else if (dir === -1) {
        const shouldCommit = success && (e.translationX > width * 0.18 || e.velocityX > 500);
        if (shouldCommit) {
          pointerY.set(
            withTiming(originY.get(), { duration: 250, easing: Easing.out(Easing.cubic) })
          );
          pointerX.set(
            withTiming(
              width,
              { duration: 260, easing: Easing.out(Easing.cubic) },
              (ok) => {
                if (ok) runOnJS(finishTurn)('prev');
              }
            )
          );
        } else {
          pointerY.set(
            withTiming(originY.get(), { duration: 220, easing: Easing.out(Easing.cubic) })
          );
          pointerX.set(
            withTiming(
              fullyOffLeftX,
              { duration: 220, easing: Easing.out(Easing.cubic) },
              (ok) => {
                if (ok) runOnJS(cancelTurn)();
              }
            )
          );
        }
      }
    });

  const tapGesture = Gesture.Tap()
    .maxDistance(10)
    .onEnd((e, success) => {
      if (success) {
        runOnJS(handleTapAt)(e.x, e.y);
      }
    });

  const composedGesture = Gesture.Exclusive(panGesture, tapGesture);

  const uniforms = useDerivedValue(() => ({
    resolution: [width, height],
    pointer: [pointerX.get(), pointerY.get()],
    origin: [originX.get(), originY.get()],
    radius,
    paperTint,
    modeDir: modeDirSV.get(),
  }));

  const canvasOverlayStyle = useAnimatedStyle(() => ({
    opacity: canvasOpacity.get(),
  }));

  const curTex = snapshots.current;
  const nextTex = snapshots.next ?? snapshots.current;
  const prevTex = snapshots.prev ?? snapshots.current;

  return (
    <GestureDetector gesture={composedGesture}>
      <View style={[styles.stage, { backgroundColor: theme.background }]}>
        {prevPage && (
          <View
            ref={prevViewRef}
            collapsable={false}
            pointerEvents="none"
            style={StyleSheet.absoluteFill}>
            <StaticPageSheet
              page={prevPage}
              theme={theme}
              fontSize={fontSize}
              lineHeight={lineHeight}
              horizontalPadding={horizontalPadding}
              width={width}
              height={height}
            />
          </View>
        )}

        {nextPage && (
          <View
            ref={nextViewRef}
            collapsable={false}
            pointerEvents="none"
            style={StyleSheet.absoluteFill}>
            <StaticPageSheet
              page={nextPage}
              theme={theme}
              fontSize={fontSize}
              lineHeight={lineHeight}
              horizontalPadding={horizontalPadding}
              width={width}
              height={height}
            />
          </View>
        )}

        <View
          ref={currentViewRef}
          collapsable={false}
          pointerEvents="none"
          style={StyleSheet.absoluteFill}>
          <StaticPageSheet
            page={currentPage}
            theme={theme}
            fontSize={fontSize}
            lineHeight={lineHeight}
            horizontalPadding={horizontalPadding}
            width={width}
            height={height}
            ttsHighlight={ttsHighlight}
          />
        </View>

        {/* Persistent 3-texture Metal Skia Canvas: 0 React state updates during drag, 0 teardown flash */}
        {effect && curTex && nextTex && prevTex && (
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, canvasOverlayStyle]}>
            <Canvas style={StyleSheet.absoluteFill}>
              <Fill>
                <Shader source={effect} uniforms={uniforms}>
                  <ImageShader
                    image={curTex}
                    fit="fill"
                    tx="clamp"
                    ty="clamp"
                    rect={{ x: 0, y: 0, width, height }}
                  />
                  <ImageShader
                    image={nextTex}
                    fit="fill"
                    tx="clamp"
                    ty="clamp"
                    rect={{ x: 0, y: 0, width, height }}
                  />
                  <ImageShader
                    image={prevTex}
                    fit="fill"
                    tx="clamp"
                    ty="clamp"
                    rect={{ x: 0, y: 0, width, height }}
                  />
                </Shader>
              </Fill>
            </Canvas>
          </Animated.View>
        )}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    overflow: 'hidden',
  },
  sheet: {
    paddingTop: 6,
  },
  chapterTitle: {
    fontWeight: '700',
    marginBottom: 16,
    letterSpacing: 0.3,
  },
  bodyParagraph: {
    textAlign: 'justify',
  },
});
