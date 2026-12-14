import { useCallback, useMemo, useRef } from "react";
import { Button as AntdButton, Checkbox, Modal as AntdModal, Select } from "antd";
import { LuCamera, LuVideo } from "react-icons/lu";
import { useReactAt } from "i18n-auto-extractor/react";

import {
  canCaptureVideo,
  CaptureErrorCode,
  captureVideoScreenshot,
  formatRecordDuration,
  getAudioAvailability,
  type RecordVideoBitrate,
  startVideoRecording,
  stopVideoRecording,
  useMediaCaptureStore,
} from "@/hooks/mediaCapture";
import {
  useAudioModeStore,
  useRTCStore,
  useSettingsStore,
  useUiStore,
} from "@/hooks/stores";
import { useJsonRpc } from "@/hooks/useJsonRpc";
import notifications from "@/notifications";
import { dark_font_style } from "@/layout/theme_color";

function GreenPulseDot() {
  return (
    <span className="relative inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center">
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
    </span>
  );
}

export function MediaCaptureControls({ compact = false }: { compact?: boolean }) {
  const { $at } = useReactAt();
  const [send] = useJsonRpc();

  const isRecording = useMediaCaptureStore(state => state.isRecording);
  const elapsedSeconds = useMediaCaptureStore(state => state.elapsedSeconds);
  const isRecordModalOpen = useMediaCaptureStore(state => state.isRecordModalOpen);
  const includeAudioPreference = useMediaCaptureStore(state => state.includeAudioPreference);
  const videoBitrate = useMediaCaptureStore(state => state.videoBitrate);
  const setRecordModalOpen = useMediaCaptureStore(state => state.setRecordModalOpen);
  const setIncludeAudioPreference = useMediaCaptureStore(state => state.setIncludeAudioPreference);
  const setVideoBitrate = useMediaCaptureStore(state => state.setVideoBitrate);

  const setDisableFocusTrap = useUiStore(state => state.setDisableVideoFocusTrap);
  const forceHttp = useSettingsStore(state => state.forceHttp);
  const audioMode = useAudioModeStore(state => state.audioMode);
  const setAudioMode = useAudioModeStore(state => state.setAudioMode);
  const mediaStream = useRTCStore(state => state.mediaStream);

  const prevFocusTrapDisabledRef = useRef(false);

  const audioAvailability = useMemo(
    () => getAudioAvailability(),
    // Re-evaluate whenever transport mode, device audio mode, or stream changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [forceHttp, audioMode, mediaStream, isRecordModalOpen],
  );

  const reportCaptureError = useCallback(
    (code: CaptureErrorCode) => {
      switch (code) {
        case "no_signal":
          notifications.error($at("No active video signal"));
          break;
        case "screenshot_failed":
          notifications.error($at("Failed to capture screenshot"));
          break;
        case "recorder_unsupported":
          notifications.error($at("Video recording is not supported by this browser"));
          break;
        case "http_recorder_unsupported":
          notifications.error($at("Video recording in HTTP mode is not supported by this browser"));
          break;
        case "start_failed":
          notifications.error($at("Failed to start recording"));
          break;
      }
    },
    [$at],
  );

  const restoreFocusTrapIfNeeded = useCallback(() => {
    const ui = useUiStore.getState();
    const hasOpenPanel = ui.sidebarView !== null || ui.topBarView !== null;
    if (!prevFocusTrapDisabledRef.current && !hasOpenPanel) {
      setDisableFocusTrap(false);
    }
  }, [setDisableFocusTrap]);

  const closeRecordModal = useCallback(() => {
    setRecordModalOpen(false);
    restoreFocusTrapIfNeeded();
  }, [setRecordModalOpen, restoreFocusTrapIfNeeded]);

  const handleScreenshot = useCallback(async () => {
    const result = await captureVideoScreenshot();
    if (!result.ok) {
      reportCaptureError(result.error);
      return;
    }
    notifications.success($at("Screenshot saved"));
  }, [$at, reportCaptureError]);

  const handleRecordClick = useCallback(() => {
    if (isRecording) {
      stopVideoRecording();
      return;
    }

    if (typeof MediaRecorder === "undefined") {
      reportCaptureError("recorder_unsupported");
      return;
    }

    if (!canCaptureVideo()) {
      reportCaptureError("no_signal");
      return;
    }

    if (!forceHttp) {
      send("getAudioMode", {}, resp => {
        if ("error" in resp) return;
        setAudioMode(String(resp.result));
      });
    }

    prevFocusTrapDisabledRef.current = useUiStore.getState().disableVideoFocusTrap;
    setDisableFocusTrap(true);
    setRecordModalOpen(true);
  }, [
    isRecording,
    forceHttp,
    send,
    setAudioMode,
    setDisableFocusTrap,
    setRecordModalOpen,
    reportCaptureError,
  ]);

  const handleConfirmStartRecording = useCallback(() => {
    const includeAudio = audioAvailability.available && includeAudioPreference;
    closeRecordModal();
    const result = startVideoRecording({
      includeAudio,
      videoBitsPerSecond: videoBitrate,
      onSaved: () => notifications.success($at("Recording saved")),
    });
    if (!result.ok) {
      reportCaptureError(result.error);
    }
  }, [
    audioAvailability.available,
    includeAudioPreference,
    videoBitrate,
    closeRecordModal,
    $at,
    reportCaptureError,
  ]);

  const audioUnavailableHint = useMemo(() => {
    if (audioAvailability.available) return null;
    switch (audioAvailability.reason) {
      case "forceHttp":
        return $at("Audio is not available in Force HTTP mode");
      case "audioDisabled":
        return $at("Device audio is disabled. Enable UAC (USB Audio Card) in the bottom bar USB menu to record sound.");
      case "noAudioTrack":
        return $at("No active audio stream available");
      default:
        return null;
    }
  }, [audioAvailability, $at]);

  const formattedDuration = formatRecordDuration(elapsedSeconds);

  return (
    <>
      {compact ? (
        <div className="flex h-full shrink-0 items-center">
          <button
            type="button"
            title={$at("Screenshot")}
            aria-label={$at("Screenshot")}
            onClick={handleScreenshot}
            className={`flex h-full shrink-0 cursor-pointer items-center border-0 bg-transparent px-2.5 text-black ${dark_font_style}`}
          >
            <LuCamera size={15} />
          </button>
          <button
            type="button"
            title={isRecording ? $at("Stop Recording") : $at("Record")}
            aria-label={isRecording ? $at("Stop Recording") : $at("Record")}
            aria-pressed={isRecording}
            onClick={handleRecordClick}
            className={
              isRecording
                ? "mx-1 flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 text-xs font-medium text-emerald-600 tabular-nums transition-colors dark:text-emerald-400"
                : `flex h-full shrink-0 cursor-pointer items-center border-0 bg-transparent px-2.5 text-black ${dark_font_style}`
            }
          >
            {isRecording ? (
              <>
                <GreenPulseDot />
                <span>{formattedDuration}</span>
              </>
            ) : (
              <LuVideo size={15} />
            )}
          </button>
        </div>
      ) : (
        <div className="flex items-center">
          <AntdButton
            type="text"
            icon={<LuCamera />}
            className="!rounded-none"
            title={$at("Screenshot")}
            onClick={handleScreenshot}
          >
            {$at("Screenshot")}
          </AntdButton>
          <AntdButton
            type="text"
            icon={isRecording ? <GreenPulseDot /> : <LuVideo />}
            className={
              isRecording
                ? "!rounded-none !bg-emerald-500/15 !font-medium !text-emerald-600 hover:!bg-emerald-500/25 dark:!text-emerald-400 tabular-nums"
                : "!rounded-none"
            }
            title={isRecording ? $at("Stop Recording") : $at("Record")}
            aria-pressed={isRecording}
            onClick={handleRecordClick}
          >
            {isRecording ? formattedDuration : $at("Record")}
          </AntdButton>
        </div>
      )}

      <AntdModal
        title={$at("Start Recording")}
        open={isRecordModalOpen}
        onOk={handleConfirmStartRecording}
        onCancel={closeRecordModal}
        okText={$at("Start Recording")}
        cancelText={$at("Cancel")}
        centered
        width={400}
      >
        <div
          className="space-y-3 py-2"
          onKeyDown={e => e.stopPropagation()}
          onKeyUp={e => e.stopPropagation()}
        >
          <p className="m-0 text-sm text-slate-600 dark:text-slate-300">
            {$at("The video will be downloaded automatically when recording stops.")}
          </p>
          <div className="space-y-1.5">
            <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
              {$at("Video Quality (Bitrate)")}
            </div>
            <Select<RecordVideoBitrate>
              value={videoBitrate}
              onChange={value => setVideoBitrate(value)}
              className="!w-full"
              options={[
                { value: 500_000, label: $at("Ultra Compact (500 kbps)") },
                { value: 1_000_000, label: $at("Compact (1 Mbps)") },
                { value: 2_000_000, label: $at("Balanced (2 Mbps)") },
                { value: 4_000_000, label: $at("High (4 Mbps)") },
              ]}
            />
          </div>
          <div className="space-y-1">
            <Checkbox
              checked={audioAvailability.available && includeAudioPreference}
              disabled={!audioAvailability.available}
              onChange={e => setIncludeAudioPreference(e.target.checked)}
            >
              {$at("Record audio")}
            </Checkbox>
            {audioUnavailableHint && (
              <p className="m-0 pl-6 text-xs text-slate-500 dark:text-slate-400">
                {audioUnavailableHint}
              </p>
            )}
          </div>
        </div>
      </AntdModal>
    </>
  );
}

export function FloatingRecordingIndicator({ visible }: { visible: boolean }) {
  const { $at } = useReactAt();
  const isRecording = useMediaCaptureStore(state => state.isRecording);
  const elapsedSeconds = useMediaCaptureStore(state => state.elapsedSeconds);

  if (!visible || !isRecording) return null;

  return (
    <button
      type="button"
      title={$at("Click to stop recording")}
      aria-label={$at("Stop Recording")}
      onClick={() => stopVideoRecording()}
      className="fixed top-2 right-3 z-50 flex cursor-pointer items-center gap-1.5 rounded-full border border-emerald-500/50 bg-white/90 px-2.5 py-1 text-xs font-medium text-emerald-700 shadow-md backdrop-blur-xs transition-colors hover:bg-emerald-50 tabular-nums dark:bg-slate-900/90 dark:text-emerald-400 dark:hover:bg-slate-800"
    >
      <GreenPulseDot />
      <span>{formatRecordDuration(elapsedSeconds)}</span>
    </button>
  );
}
