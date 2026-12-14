import { create } from "zustand";

import {
  useAudioModeStore,
  useRTCStore,
  useSettingsStore,
  useVideoStore,
} from "@/hooks/stores";

export type AudioUnavailableReason = "forceHttp" | "audioDisabled" | "noAudioTrack";

export interface AudioAvailability {
  available: boolean;
  reason?: AudioUnavailableReason;
}

export type CaptureErrorCode =
  | "no_signal"
  | "screenshot_failed"
  | "recorder_unsupported"
  | "http_recorder_unsupported"
  | "start_failed";

export interface MediaCaptureMessages {
  recordingSaved: string;
}

export type RecordVideoBitrate = 500_000 | 1_000_000 | 2_000_000 | 4_000_000;

export const DEFAULT_RECORD_VIDEO_BITRATE: RecordVideoBitrate = 2_000_000;

const RECORD_VIDEO_BITRATE_STORAGE_KEY = "recordVideoBitrate";
const VALID_RECORD_VIDEO_BITRATES: readonly RecordVideoBitrate[] = [
  500_000,
  1_000_000,
  2_000_000,
  4_000_000,
];

function readStoredVideoBitrate(): RecordVideoBitrate {
  try {
    const parsed = Number(window.localStorage.getItem(RECORD_VIDEO_BITRATE_STORAGE_KEY));
    if (VALID_RECORD_VIDEO_BITRATES.includes(parsed as RecordVideoBitrate)) {
      return parsed as RecordVideoBitrate;
    }
  } catch {
    // Ignore storage errors in private mode.
  }
  return DEFAULT_RECORD_VIDEO_BITRATE;
}

function writeStoredVideoBitrate(bitrate: RecordVideoBitrate) {
  try {
    window.localStorage.setItem(RECORD_VIDEO_BITRATE_STORAGE_KEY, String(bitrate));
  } catch {
    // Ignore storage errors in private mode.
  }
}

interface MediaCaptureState {
  isRecording: boolean;
  elapsedSeconds: number;
  recordingWithAudio: boolean;
  isRecordModalOpen: boolean;
  includeAudioPreference: boolean;
  videoBitrate: RecordVideoBitrate;
  setRecordModalOpen: (open: boolean) => void;
  setIncludeAudioPreference: (enabled: boolean) => void;
  setVideoBitrate: (bitrate: RecordVideoBitrate) => void;
}

export const useMediaCaptureStore = create<MediaCaptureState>()(set => ({
  isRecording: false,
  elapsedSeconds: 0,
  recordingWithAudio: false,
  isRecordModalOpen: false,
  includeAudioPreference: true,
  videoBitrate: readStoredVideoBitrate(),
  setRecordModalOpen: open => set({ isRecordModalOpen: open }),
  setIncludeAudioPreference: enabled => set({ includeAudioPreference: enabled }),
  setVideoBitrate: bitrate => {
    writeStoredVideoBitrate(bitrate);
    set({ videoBitrate: bitrate });
  },
}));

// Module-level recorder state so recording survives responsive/mobile bar
// unmounts (e.g. opening Settings or Clipboard on mobile while recording).
let activeRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let recordTimerId: number | null = null;
let recordStartMs = 0;
let activeMimeType = "";
let activeVideoTrack: MediaStreamTrack | null = null;
let activeTrackEndedHandler: (() => void) | null = null;
let onSavedCallback: (() => void) | null = null;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatTimestamp(date = new Date()): string {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  );
}

export function formatRecordDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

function triggerBlobDownload(blob: Blob, filename: string, revokeDelayMs = 2000) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
}

function getActiveVideoElement(): HTMLVideoElement | null {
  return document.getElementById("kvm-video-stream") as HTMLVideoElement | null;
}

export function canCaptureVideo(): boolean {
  const hdmiState = useVideoStore.getState().hdmiState;
  if (hdmiState !== "ready") return false;
  const video = getActiveVideoElement();
  if (!video) return false;
  return video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2;
}

export function getAudioAvailability(): AudioAvailability {
  const forceHttp = useSettingsStore.getState().forceHttp;
  if (forceHttp) {
    return { available: false, reason: "forceHttp" };
  }

  const audioMode = useAudioModeStore.getState().audioMode;
  if (!audioMode || audioMode === "disabled") {
    return { available: false, reason: "audioDisabled" };
  }

  const mediaStream = useRTCStore.getState().mediaStream;
  const hasLiveAudio = Boolean(
    mediaStream?.getAudioTracks().some(track => track.readyState === "live"),
  );
  if (!hasLiveAudio) {
    return { available: false, reason: "noAudioTrack" };
  }

  return { available: true };
}

function pickSupportedMimeType(includeAudio: boolean): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }

  const candidates = includeAudio
    ? [
        "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4",
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ]
    : [
        "video/mp4;codecs=avc1.42E01E",
        "video/mp4;codecs=avc1",
        "video/mp4",
        "video/webm;codecs=vp9",
        "video/webm;codecs=vp8",
        "video/webm",
      ];

  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return "";
}

function cleanupRecorderListeners() {
  if (recordTimerId !== null) {
    window.clearInterval(recordTimerId);
    recordTimerId = null;
  }
  if (activeVideoTrack && activeTrackEndedHandler) {
    activeVideoTrack.removeEventListener("ended", activeTrackEndedHandler);
  }
  activeVideoTrack = null;
  activeTrackEndedHandler = null;
}

export async function captureVideoScreenshot(): Promise<
  { ok: true } | { ok: false; error: CaptureErrorCode }
> {
  if (!canCaptureVideo()) {
    return { ok: false, error: "no_signal" };
  }

  const video = getActiveVideoElement();
  if (!video) {
    return { ok: false, error: "no_signal" };
  }

  try {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return { ok: false, error: "screenshot_failed" };
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, "image/png");
    });
    if (!blob) {
      return { ok: false, error: "screenshot_failed" };
    }

    triggerBlobDownload(blob, `picokvm-${formatTimestamp()}.png`);
    return { ok: true };
  } catch (err) {
    console.error("Failed to capture screenshot:", err);
    return { ok: false, error: "screenshot_failed" };
  }
}

export function startVideoRecording(options: {
  includeAudio: boolean;
  videoBitsPerSecond?: RecordVideoBitrate;
  onSaved?: () => void;
}): { ok: true } | { ok: false; error: CaptureErrorCode } {
  if (activeRecorder && activeRecorder.state !== "inactive") {
    return { ok: true };
  }

  if (typeof MediaRecorder === "undefined") {
    return { ok: false, error: "recorder_unsupported" };
  }

  if (!canCaptureVideo()) {
    return { ok: false, error: "no_signal" };
  }

  const video = getActiveVideoElement();
  if (!video) {
    return { ok: false, error: "no_signal" };
  }

  const forceHttp = useSettingsStore.getState().forceHttp;
  const mediaStream = useRTCStore.getState().mediaStream;
  const audioAvailability = getAudioAvailability();
  const actualIncludeAudio = options.includeAudio && audioAvailability.available;

  let videoTrack: MediaStreamTrack | undefined;
  let audioTrack: MediaStreamTrack | undefined;

  if (!forceHttp && mediaStream) {
    videoTrack = mediaStream.getVideoTracks().find(t => t.readyState === "live");
    if (actualIncludeAudio) {
      audioTrack = mediaStream.getAudioTracks().find(t => t.readyState === "live");
    }
  }

  if (!videoTrack) {
    const captureFn =
      (video as HTMLVideoElement & {
        captureStream?: () => MediaStream;
        mozCaptureStream?: () => MediaStream;
      }).captureStream ||
      (video as HTMLVideoElement & {
        mozCaptureStream?: () => MediaStream;
      }).mozCaptureStream;

    if (typeof captureFn !== "function") {
      return {
        ok: false,
        error: forceHttp ? "http_recorder_unsupported" : "recorder_unsupported",
      };
    }

    try {
      const captured = captureFn.call(video);
      videoTrack = captured.getVideoTracks().find(t => t.readyState === "live");
    } catch (err) {
      console.error("Failed to capture video element stream:", err);
      return {
        ok: false,
        error: forceHttp ? "http_recorder_unsupported" : "start_failed",
      };
    }
  }

  if (!videoTrack) {
    return { ok: false, error: "no_signal" };
  }

  const tracks: MediaStreamTrack[] = [videoTrack];
  if (actualIncludeAudio && audioTrack) {
    tracks.push(audioTrack);
  }
  const recordStream = new MediaStream(tracks);
  const hasAudio = Boolean(actualIncludeAudio && audioTrack);
  const mimeType = pickSupportedMimeType(hasAudio);

  try {
    const recorderOptions: MediaRecorderOptions = {
      videoBitsPerSecond: options.videoBitsPerSecond ?? DEFAULT_RECORD_VIDEO_BITRATE,
    };
    if (mimeType) {
      recorderOptions.mimeType = mimeType;
    }
    if (hasAudio) {
      recorderOptions.audioBitsPerSecond = 128_000;
    }

    const recorder = new MediaRecorder(recordStream, recorderOptions);
    recordedChunks = [];
    activeRecorder = recorder;
    activeMimeType = recorder.mimeType || mimeType || "video/webm";
    onSavedCallback = options.onSaved ?? null;
    recordStartMs = Date.now();

    recorder.ondataavailable = event => {
      if (event.data && event.data.size > 0) {
        recordedChunks.push(event.data);
      }
    };

    recorder.onstop = () => {
      cleanupRecorderListeners();
      const chunks = recordedChunks;
      const finalMime = activeMimeType || "video/webm";
      const savedCb = onSavedCallback;
      recordedChunks = [];
      activeRecorder = null;
      activeMimeType = "";
      onSavedCallback = null;

      useMediaCaptureStore.setState({
        isRecording: false,
        elapsedSeconds: 0,
        recordingWithAudio: false,
      });

      if (chunks.length > 0) {
        const blob = new Blob(chunks, { type: finalMime });
        if (blob.size > 0) {
          const ext = finalMime.toLowerCase().includes("mp4") ? "mp4" : "webm";
          triggerBlobDownload(blob, `picokvm-${formatTimestamp()}.${ext}`, 10_000);
          savedCb?.();
        }
      }
    };

    recorder.onerror = event => {
      console.error("MediaRecorder error:", event);
      stopVideoRecording();
    };

    activeVideoTrack = videoTrack;
    activeTrackEndedHandler = () => {
      stopVideoRecording();
    };
    videoTrack.addEventListener("ended", activeTrackEndedHandler);

    recorder.start(1000);

    useMediaCaptureStore.setState({
      isRecording: true,
      elapsedSeconds: 0,
      recordingWithAudio: hasAudio,
    });

    recordTimerId = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - recordStartMs) / 1000);
      useMediaCaptureStore.setState({ elapsedSeconds: elapsed });
    }, 500);

    return { ok: true };
  } catch (err) {
    console.error("Failed to start MediaRecorder:", err);
    cleanupRecorderListeners();
    recordedChunks = [];
    activeRecorder = null;
    activeMimeType = "";
    onSavedCallback = null;
    return { ok: false, error: "start_failed" };
  }
}

export function stopVideoRecording() {
  if (!activeRecorder) return;
  if (activeRecorder.state !== "inactive") {
    try {
      activeRecorder.stop();
    } catch (err) {
      console.error("Failed to stop MediaRecorder:", err);
      cleanupRecorderListeners();
      activeRecorder = null;
      recordedChunks = [];
      useMediaCaptureStore.setState({
        isRecording: false,
        elapsedSeconds: 0,
        recordingWithAudio: false,
      });
    }
  }
}
