import { useCallback, useEffect, useState, useRef } from "react";
import { useResizeObserver } from "usehooks-ts";
import JMuxer from "jmuxer";

import { useRTCStore, useVideoStore, useSettingsStore } from "@/hooks/stores";
import { registerHttpVideoReconnect } from "@/hooks/videoSession";

export const useVideoStream = (
  videoElm: React.RefObject<HTMLVideoElement>,
  audioElm: React.RefObject<HTMLAudioElement>
) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const mediaStream = useRTCStore(state => state.mediaStream);
  const peerConnectionState = useRTCStore(state => state.peerConnectionState);
  const setPeerConnectionState = useRTCStore(state => state.setPeerConnectionState);
  const forceHttp = useSettingsStore(state => state.forceHttp);
  const hdmiState = useVideoStore(state => state.hdmiState);
  const { setClientSize: setVideoClientSize, setSize: setVideoSize } = useVideoStore();
  const jmuxerRef = useRef<any>(null);
  const httpStreamControlRef = useRef<{
    restart: () => void;
    needsRecovery: () => boolean;
  } | null>(null);
  const prevHdmiStateRef = useRef(hdmiState);

  const updateVideoSizeStore = useCallback((videoElm: HTMLVideoElement) => {
    setVideoClientSize(videoElm.clientWidth, videoElm.clientHeight);
    setVideoSize(videoElm.videoWidth, videoElm.videoHeight);
  }, [setVideoClientSize, setVideoSize]);

  const markAsPlaying = useCallback(() => {
    setIsPlaying(true);
    if (videoElm.current) {
      updateVideoSizeStore(videoElm.current);
    }
  }, [updateVideoSizeStore, videoElm]);

  const onVideoPlaying = useCallback(() => {
    markAsPlaying();
  }, [markAsPlaying]);

  const handlePlayClick = useCallback(() => {
    videoElm.current?.play();
  }, [videoElm]);

  const videoKeyUpHandler = useCallback((e: KeyboardEvent) => {
    if (!videoElm.current) return;
    if (e.code === "Space" && videoElm.current.paused) {
      videoElm.current.play();
    }
  }, [videoElm]);

  useResizeObserver({
    ref: videoElm as React.RefObject<HTMLElement>,
    onResize: ({ width, height }) => {
      if (width && height && videoElm.current) {
        updateVideoSizeStore(videoElm.current);
      }
    },
  });

  const addStreamToVideoElm = useCallback((mediaStream: MediaStream) => {
    if (!videoElm.current) return;
    videoElm.current.srcObject = mediaStream;
    updateVideoSizeStore(videoElm.current);
  }, [updateVideoSizeStore, videoElm]);

  const addStreamToAudioElm = useCallback((mediaStream: MediaStream) => {
    if (!audioElm.current) return;
    audioElm.current.srcObject = mediaStream;
  }, [audioElm]);

  const setupVideoEventListeners = useCallback(() => {
    const videoElmRefValue = videoElm.current;
    if (!videoElmRefValue) return;

    const abortController = new AbortController();
    const signal = abortController.signal;

    videoElmRefValue.addEventListener("keyup", videoKeyUpHandler, { signal });
    videoElmRefValue.addEventListener("playing", onVideoPlaying, { signal });
    videoElmRefValue.addEventListener("play", onVideoPlaying, { signal });

    return () => abortController.abort();
  }, [onVideoPlaying, videoKeyUpHandler, videoElm]);

  useEffect(() => {
    if (videoElm.current) updateVideoSizeStore(videoElm.current);
  }, [updateVideoSizeStore]);

  useEffect(() => {
    if (!mediaStream || forceHttp) {
      if (forceHttp) {
        if (videoElm.current?.srcObject) {
          videoElm.current.srcObject = null;
        }
        if (audioElm.current?.srcObject) {
          audioElm.current.srcObject = null;
        }
      }
      return;
    }
    addStreamToVideoElm(mediaStream);
    addStreamToAudioElm(mediaStream);
  }, [mediaStream, addStreamToVideoElm, addStreamToAudioElm, forceHttp, videoElm, audioElm]);

  useEffect(() => {
    if (!forceHttp || !videoElm.current) return;

    let disposed = false;
    let activeController: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let watchdogInterval: ReturnType<typeof setInterval> | null = null;
    let generation = 0;
    let consecutiveFailures = 0;
    let streamActive = false;
    let hasReceivedData = false;
    let lastDataAt = Date.now();

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const clearWatchdog = () => {
      if (watchdogInterval !== null) {
        clearInterval(watchdogInterval);
        watchdogInterval = null;
      }
    };

    const destroyMuxer = () => {
      if (jmuxerRef.current) {
        jmuxerRef.current.destroy();
        jmuxerRef.current = null;
      }
    };

    const startStream = (resetFailures: boolean) => {
      if (disposed || !videoElm.current) return;

      const myGen = ++generation;
      clearRetryTimer();
      clearWatchdog();
      activeController?.abort();
      destroyMuxer();

      if (resetFailures) {
        consecutiveFailures = 0;
      }

      streamActive = false;
      hasReceivedData = false;
      lastDataAt = Date.now();

      if (videoElm.current.srcObject) {
        videoElm.current.srcObject = null;
      }
      if (audioElm.current?.srcObject) {
        audioElm.current.srcObject = null;
      }

      jmuxerRef.current = new JMuxer({
        node: videoElm.current,
        mode: "video",
        flushingTime: 0,
        fps: 60,
        debug: false,
      });

      markAsPlaying();
      setPeerConnectionState("connecting");

      const controller = new AbortController();
      activeController = controller;
      let abortedByWatchdog = false;
      let abortedByFetchTimeout = false;

      watchdogInterval = setInterval(() => {
        if (disposed || myGen !== generation) return;
        if (!hasReceivedData) return;

        // While HDMI has no active video signal the encoder produces no frames;
        // pause the stall watchdog instead of misreporting a connection error.
        if (useVideoStore.getState().hdmiState !== "ready") {
          lastDataAt = Date.now();
          return;
        }

        const msSinceLastData = Date.now() - lastDataAt;
        if (msSinceLastData <= 10000) return;

        console.warn("[forceHttp] Stream watchdog triggered while HDMI ready (no data for 10s), reconnecting");
        abortedByWatchdog = true;
        controller.abort();
      }, 1000);

      const scheduleReconnect = (delayMs: number) => {
        if (disposed || myGen !== generation) return;
        clearRetryTimer();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!disposed && myGen === generation) {
            startStream(false);
          }
        }, delayMs);
      };

      const fetchStream = async () => {
        let eofClean = false;
        const fetchTimeout = setTimeout(() => {
          abortedByFetchTimeout = true;
          controller.abort();
        }, 5000);

        try {
          const response = await fetch("/video/stream", { signal: controller.signal });
          clearTimeout(fetchTimeout);

          if (disposed || myGen !== generation) return;

          if (!response.ok) {
            throw new Error(`HTTP ${response.status} ${response.statusText}`);
          }

          const reader = response.body?.getReader();
          if (!reader) {
            throw new Error("No reader available from /video/stream response");
          }

          streamActive = true;
          consecutiveFailures = 0;
          lastDataAt = Date.now();
          setPeerConnectionState("connected");

          while (true) {
            const { done, value } = await reader.read();
            if (disposed || myGen !== generation) return;

            if (done) {
              eofClean = true;
              break;
            }

            if (value && value.length > 0) {
              lastDataAt = Date.now();
              hasReceivedData = true;
              jmuxerRef.current?.feed({ video: value });
            }
          }
        } catch (error: any) {
          clearTimeout(fetchTimeout);
          if (disposed || myGen !== generation) return;
          if (error?.name !== "AbortError" || abortedByWatchdog || abortedByFetchTimeout) {
            console.warn("[forceHttp] Stream interrupted, will reconnect:", error);
          }
        } finally {
          clearTimeout(fetchTimeout);
        }

        if (disposed || myGen !== generation) return;

        clearWatchdog();
        streamActive = false;

        // A clean EOF while HDMI has no signal (e.g. reverse-proxy idle timeout)
        // is expected; reconnect silently without raising ConnectionFailedOverlay.
        if (eofClean && useVideoStore.getState().hdmiState !== "ready") {
          scheduleReconnect(1000);
          return;
        }

        if (abortedByWatchdog) {
          consecutiveFailures++;
          if (consecutiveFailures >= 3) {
            setPeerConnectionState("failed");
          }
          scheduleReconnect(500);
          return;
        }

        consecutiveFailures++;
        if (consecutiveFailures >= 3) {
          setPeerConnectionState("failed");
        }
        scheduleReconnect(Math.min(1000 * consecutiveFailures, 5000));
      };

      void fetchStream();
    };

    httpStreamControlRef.current = {
      restart: () => startStream(true),
      needsRecovery: () => hasReceivedData || !streamActive,
    };
    registerHttpVideoReconnect(async () => {
      startStream(true);
    });

    startStream(true);

    return () => {
      disposed = true;
      generation++;
      clearRetryTimer();
      clearWatchdog();
      activeController?.abort();
      destroyMuxer();
      httpStreamControlRef.current = null;
      registerHttpVideoReconnect(null);
    };
  }, [forceHttp, videoElm, audioElm, markAsPlaying, setPeerConnectionState]);

  // When HDMI signal comes back in forceHttp mode, rebuild JMuxer and
  // reconnect /video/stream if the previous muxer already played frames (or the
  // stream was retrying/stopped), so restored video or resolution changes render
  // immediately without stalling.
  useEffect(() => {
    const prev = prevHdmiStateRef.current;
    prevHdmiStateRef.current = hdmiState;
    if (!forceHttp) return;
    if (prev !== "ready" && hdmiState === "ready") {
      const ctrl = httpStreamControlRef.current;
      if (ctrl?.needsRecovery()) {
        ctrl.restart();
      }
    }
  }, [forceHttp, hdmiState]);

  return {
    isPlaying,
    peerConnectionState,
    onVideoPlaying,
    handlePlayClick,
    setupVideoEventListeners,
  };
};
