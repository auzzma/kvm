import { type CSSProperties, type RefObject, useLayoutEffect, useMemo, useState } from "react";
import { useResizeObserver } from "usehooks-ts";

import { useVideoStore, useSettingsStore} from "@/hooks/stores";

import { useVideoStream } from "./useVideoStream";
import { usePointerLock } from "./usePointerLock";

// Default 1080p 16:9 box when the device boots with no HDMI signal yet.
const DEFAULT_NO_SIGNAL_WIDTH = 1920;
const DEFAULT_NO_SIGNAL_HEIGHT = 1080;

function computeContainedBox(containerW: number, containerH: number, aspectRatio: number) {
  if (containerW <= 0 || containerH <= 0 || aspectRatio <= 0) return null;
  let width = containerW;
  let height = containerW / aspectRatio;
  if (height > containerH) {
    height = containerH;
    width = containerH * aspectRatio;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

// Sizes the no-signal placeholder and its backing <video> hit target to match
// the last real HDMI display aspect ratio (or 16:9 1080p if never connected),
// fitted inside the viewport without stretching across letterbox margins.
export function useNoSignalBoxStyle(
  viewportRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): CSSProperties {
  const lastSignalWidth = useVideoStore(state => state.lastSignalWidth);
  const lastSignalHeight = useVideoStore(state => state.lastSignalHeight);
  const videoWidth = useVideoStore(state => state.width);
  const videoHeight = useVideoStore(state => state.height);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  useLayoutEffect(() => {
    if (!enabled) return;
    const el = viewportRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    setViewportSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
  }, [enabled, viewportRef]);

  useResizeObserver({
    ref: viewportRef as RefObject<HTMLElement>,
    onResize: ({ width, height }) => {
      if (!width || !height) return;
      setViewportSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
    },
  });

  const targetWidth =
    lastSignalWidth > 0 && lastSignalHeight > 0
      ? lastSignalWidth
      : videoWidth > 0 && videoHeight > 0
        ? videoWidth
        : DEFAULT_NO_SIGNAL_WIDTH;
  const targetHeight =
    lastSignalWidth > 0 && lastSignalHeight > 0
      ? lastSignalHeight
      : videoWidth > 0 && videoHeight > 0
        ? videoHeight
        : DEFAULT_NO_SIGNAL_HEIGHT;

  return useMemo<CSSProperties>(() => {
    const fitted = computeContainedBox(
      viewportSize.width,
      viewportSize.height,
      targetWidth / targetHeight,
    );
    if (fitted) {
      return {
        width: `${fitted.width}px`,
        height: `${fitted.height}px`,
        maxWidth: "100%",
        maxHeight: "100%",
      };
    }
    return {
      aspectRatio: `${targetWidth} / ${targetHeight}`,
      width: "100%",
      height: "auto",
      maxWidth: "100%",
      maxHeight: "100%",
    };
  }, [viewportSize.width, viewportSize.height, targetWidth, targetHeight]);
}

export const useVideoOverlays = (
  videoStream: ReturnType<typeof useVideoStream>,
  pointerLock: ReturnType<typeof usePointerLock>,
  videoEffects: any
) => {
  const hdmiState = useVideoStore(state => state.hdmiState);
  const videoWidth = useVideoStore(state => state.width);
  const videoHeight = useVideoStore(state => state.height);

  const forceHttp = useSettingsStore(state => state.forceHttp);
  const controlWithoutHdmi = useSettingsStore(state => state.controlWithoutHdmi);
  const hdmiError = ["no_lock", "no_signal", "out_of_range"].includes(hdmiState);
  const isVideoLoading = !videoStream.isPlaying;

  const showPointerLockBar = useMemo(() => {
    if (videoEffects.settings.mouseMode !== "relative") return false;
    if (!pointerLock.isPointerLockPossible) return false;
    if (pointerLock.isPointerLockActive) return false;
    if (isVideoLoading) return false;
    if (!videoStream.isPlaying) return false;
    if (videoHeight === 0 || videoWidth === 0) return false;
    return true;
  }, [
    videoStream.isPlaying,
    pointerLock.isPointerLockActive,
    pointerLock.isPointerLockPossible,
    isVideoLoading,
    videoEffects.settings.mouseMode,
    videoHeight,
    videoWidth,
  ]);

  const showNoAutoplayOverlay = useMemo(() => {
    if (videoStream.peerConnectionState !== "connected" || !forceHttp ) return false;
    if (videoStream.isPlaying) return false;
    if (hdmiError) return false;
    if (videoHeight === 0 || videoWidth === 0) return false;
    return true;
  }, [hdmiError, videoStream.isPlaying, videoStream.peerConnectionState, videoHeight, videoWidth]);

  const shouldHideVideo = isVideoLoading || hdmiError || (videoStream.peerConnectionState !== "connected" && !forceHttp);
  const showConnectionOverlays = videoStream.peerConnectionState === "connected" || forceHttp;
  const showNoSignalPlaceholder = showConnectionOverlays && controlWithoutHdmi && hdmiState === "no_signal";
  const showNoSignalPointerLockHint =
    showNoSignalPlaceholder &&
    videoEffects.settings.mouseMode === "relative" &&
    pointerLock.isPointerLockPossible &&
    !pointerLock.isPointerLockActive;
  const showLoadingOverlay = isVideoLoading && !showNoSignalPlaceholder;
  const showHDMIError = hdmiError && !showNoSignalPlaceholder;

  return {
    forceHttp,
    showPointerLockBar,
    showNoAutoplayOverlay,
    showConnectionOverlays,
    showLoadingOverlay,
    showHDMIError,
    showNoSignalPlaceholder,
    showNoSignalPointerLockHint,
    shouldHideVideo,
    hdmiState,
  };
};
