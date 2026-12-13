import { useCallback, useEffect, useState, useRef } from "react";
import { useResizeObserver } from "usehooks-ts";
import JMuxer from "jmuxer";

import { useRTCStore, useVideoStore, useSettingsStore } from "@/hooks/stores";
import { registerHttpVideoReconnect } from "@/hooks/videoSession";

// The HTTP transport needs no signaling handshake, so a dropped stream can be
// reopened directly. Backoff doubles per failed attempt up to the cap, then the
// loop stops and lets the failure overlay offer the switch back to WebRTC.
// The windows are sized to give up inside 15s: a stall plus the first retry plus
// two failed connects is 12.5s, and a silent start is 5s + 1s + 5s.
const HTTP_CONNECT_TIMEOUT = 3000;
const HTTP_FIRST_FRAME_TIMEOUT = 5000;
const HTTP_STALL_TIMEOUT = 5000;
const HTTP_RECONNECT_BASE_DELAY = 1000;
const HTTP_RECONNECT_MAX_DELAY = 10000;
const HTTP_RECONNECT_MAX_ATTEMPTS = 2;

// The input states the device reports when its capture side has no usable HDMI
// signal. A stream that stays silent in one of them is idle on purpose, not dead.
const HDMI_FAULT_STATES = ["no_signal", "no_lock", "out_of_range"];
const isHdmiFault = () => HDMI_FAULT_STATES.includes(useVideoStore.getState().hdmiState);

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

    const videoNode = videoElm.current;
    console.log("[forceHttp] Setting up HTTP video stream");

    let disposed = false;
    let sessionAbort: AbortController | null = null;
    let attemptAbort: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let loopRunning = false;
    let everReceivedFrames = false;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const destroyMuxer = () => {
      if (jmuxerRef.current) {
        jmuxerRef.current.destroy();
        jmuxerRef.current = null;
      }
    };

    const createFreshMuxer = () => {
      destroyMuxer();
      if (videoNode.srcObject) {
        videoNode.srcObject = null;
      }
      if (audioElm.current?.srcObject) {
        audioElm.current.srcObject = null;
      }
      jmuxerRef.current = new JMuxer({
        node: videoNode,
        mode: "video",
        flushingTime: 0,
        fps: 60,
        debug: false,
      });
    };

    const sleep = (ms: number, signal: AbortSignal) =>
      new Promise<void>(resolve => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const onAbort = () => {
          clearRetryTimer();
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        retryTimer = setTimeout(() => {
          retryTimer = null;
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
      });

    // Runs one stream attempt and reports whether it delivered any frame and
    // whether it ended cleanly while HDMI had no usable signal.
    const runAttempt = async (
      signal: AbortSignal,
    ): Promise<{ receivedFrames: boolean; silentHdmiFaultEof: boolean }> => {
      if (signal.aborted) {
        return { receivedFrames: false, silentHdmiFaultEof: false };
      }

      let receivedFrames = false;
      let lastDataAt = Date.now();
      let abortReason = "";
      let eofClean = false;

      const startedAt = Date.now();
      const watchdog = setInterval(() => {
        // While HDMI has no usable signal (either before first frame or after
        // the host enters display sleep), the encoder produces no frames on
        // purpose; keep the connection marked up and pause the stall timer.
        if (isHdmiFault()) {
          lastDataAt = Date.now();
          if (!receivedFrames) {
            setPeerConnectionState("connected");
          }
          return;
        }

        if (!receivedFrames) {
          if (Date.now() - startedAt <= HTTP_FIRST_FRAME_TIMEOUT) return;
          abortReason = `no first frame within ${HTTP_FIRST_FRAME_TIMEOUT}ms`;
          console.error("[forceHttp] Stream watchdog triggered (", abortReason, ")");
          attemptAbort?.abort();
          return;
        }

        if (Date.now() - lastDataAt <= HTTP_STALL_TIMEOUT) return;
        abortReason = `no data for ${HTTP_STALL_TIMEOUT}ms`;
        console.error("[forceHttp] Stream watchdog triggered (", abortReason, ")");
        attemptAbort?.abort();
      }, 1000);

      const fetchController = new AbortController();
      const abortFetch = () => fetchController.abort();
      signal.addEventListener("abort", abortFetch, { once: true });

      try {
        const connectTimer = setTimeout(() => {
          abortReason = `no response within ${HTTP_CONNECT_TIMEOUT}ms`;
          fetchController.abort();
        }, HTTP_CONNECT_TIMEOUT);

        let response: Response;
        try {
          response = await fetch("/video/stream", { signal: fetchController.signal });
        } finally {
          clearTimeout(connectTimer);
        }

        if (!response.ok) {
          console.error("[forceHttp] Response not OK:", response.status, response.statusText);
          return { receivedFrames: false, silentHdmiFaultEof: false };
        }

        const reader = response.body?.getReader();
        if (!reader) {
          console.error("[forceHttp] No reader available from response body");
          return { receivedFrames: false, silentHdmiFaultEof: false };
        }

        if (isHdmiFault()) {
          setPeerConnectionState("connected");
        }

        let frameCount = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            eofClean = true;
            console.log("[forceHttp] Stream ended, total frames:", frameCount);
            break;
          }
          if (!value || value.length === 0) continue;

          lastDataAt = Date.now();
          frameCount++;
          if (!receivedFrames) {
            receivedFrames = true;
            everReceivedFrames = true;
            console.log("[forceHttp] First frame received, size:", value.length);
            setPeerConnectionState("connected");
          }
          jmuxerRef.current?.feed({ video: value });
        }

        return {
          receivedFrames,
          silentHdmiFaultEof: eofClean && isHdmiFault(),
        };
      } catch (error: any) {
        if (error?.name !== "AbortError") {
          console.error("[forceHttp] Stream attempt failed:", error);
        } else if (abortReason) {
          console.error("[forceHttp] Stream attempt aborted:", abortReason);
        }
        return { receivedFrames, silentHdmiFaultEof: false };
      } finally {
        signal.removeEventListener("abort", abortFetch);
        clearInterval(watchdog);
      }
    };

    const startSession = () => {
      if (disposed) return;

      sessionAbort?.abort();
      attemptAbort?.abort();
      clearRetryTimer();

      const mySession = new AbortController();
      sessionAbort = mySession;
      everReceivedFrames = false;

      createFreshMuxer();
      markAsPlaying();
      setPeerConnectionState(isHdmiFault() ? "connected" : "connecting");

      const runReconnectLoop = async () => {
        loopRunning = true;
        let consecutiveFailures = 0;

        try {
          while (!disposed && !mySession.signal.aborted) {
            attemptAbort = new AbortController();
            const abortAttempt = () => attemptAbort?.abort();
            mySession.signal.addEventListener("abort", abortAttempt, { once: true });
            if (mySession.signal.aborted) attemptAbort.abort();

            const { receivedFrames, silentHdmiFaultEof } = await runAttempt(attemptAbort.signal);
            mySession.signal.removeEventListener("abort", abortAttempt);

            if (disposed || mySession.signal.aborted) return;

            // Clean EOF while HDMI has no signal (e.g. reverse-proxy idle timeout):
            // reconnect quietly without counting towards failure or flashing overlays.
            if (silentHdmiFaultEof) {
              await sleep(HTTP_RECONNECT_BASE_DELAY, mySession.signal);
              continue;
            }

            consecutiveFailures = receivedFrames ? 0 : consecutiveFailures + 1;

            if (consecutiveFailures >= HTTP_RECONNECT_MAX_ATTEMPTS) {
              console.error("[forceHttp] Giving up after", consecutiveFailures, "failed attempt(s)");
              setPeerConnectionState("failed");
              return;
            }

            const delay = Math.min(
              HTTP_RECONNECT_BASE_DELAY * 2 ** Math.max(0, consecutiveFailures - 1),
              HTTP_RECONNECT_MAX_DELAY,
            );
            console.log("[forceHttp] Reconnecting in", delay, "ms after", consecutiveFailures, "failure(s)");
            setPeerConnectionState(isHdmiFault() ? "connected" : "connecting");
            await sleep(delay, mySession.signal);
          }
        } finally {
          if (sessionAbort === mySession) {
            loopRunning = false;
          }
        }
      };

      void runReconnectLoop();
    };

    httpStreamControlRef.current = {
      restart: () => startSession(),
      needsRecovery: () => everReceivedFrames || !loopRunning,
    };
    registerHttpVideoReconnect(async () => {
      startSession();
    });

    startSession();

    return () => {
      disposed = true;
      sessionAbort?.abort();
      attemptAbort?.abort();
      clearRetryTimer();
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
