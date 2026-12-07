import { useCallback } from "react";

import { useJsonRpc } from "@/hooks/useJsonRpc";
import { type HidState, useHidStore, useRTCStore, useSettingsStore } from "@/hooks/stores";
import { isUsbConfigured, isUsbSuspended } from "@/hooks/usbState";
import notifications from "@/notifications";

function formatWakeupError(error: { data?: string; message?: string }) {
  return error.data || error.message || "Unknown error";
}

// Asks the device to wake the host over USB. The device signals a remote wakeup
// resume and then delivers a real keypress, because a resume signal alone does
// not bring every host back up.
export function useUsbWakeup() {
  const [send] = useJsonRpc();

  return useCallback((onDone?: unknown) => {
    let settled = false;
    const finish = typeof onDone === "function" ? (onDone as () => void) : undefined;
    const settle = () => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      finish?.();
    };
    const fallbackTimer = finish ? window.setTimeout(settle, 5000) : undefined;

    send("sendUsbWakeupSignal", {}, resp => {
      if ("error" in resp) {
        notifications.error(
          `Failed to send USB wakeup signal: ${formatWakeupError(resp.error)}`,
        );
        settle();
        return;
      }
      send("getUSBState", {}, stateResp => {
        if (!("error" in stateResp) && typeof stateResp.result === "string") {
          useHidStore.getState().setUsbState(stateResp.result as HidState["usbState"]);
        }
        settle();
      });
    });
  }, [send]);
}

// Share the in-flight lock and cooldown across keyboard and mouse. The device
// can take up to 500 ms to wait for USB, and pointer events arrive many times
// per second.
let inputWakeInFlightUntil = 0;
let nextInputWakeAt = 0;
let nextInputWakeErrorToastAt = 0;
const INPUT_WAKE_IN_FLIGHT_TIMEOUT_MS = 5000;
const INPUT_WAKE_COOLDOWN_MS = 1000;
const INPUT_WAKE_ERROR_TOAST_COOLDOWN_MS = 10000;

export function useWakeUsbOnInput() {
  const [send] = useJsonRpc();

  return useCallback((input: "keyboard" | "mouse") => {
    const settings = useSettingsStore.getState();
    if (!settings.controlWithoutHdmi) return false;

    const hid = useHidStore.getState();
    if (!hid.usbEmulationEnabled || hid.isReinitializingGadget || !isUsbSuspended(hid.usbState)) return false;
    if (input === "keyboard" ? !hid.usbKeyboardEnabled : !hid.usbMouseEnabled) return false;

    const now = Date.now();
    const controlReady = settings.forceHttp || useRTCStore.getState().rpcDataChannel?.readyState === "open";
    if (controlReady && now >= inputWakeInFlightUntil && now >= nextInputWakeAt) {
      inputWakeInFlightUntil = now + INPUT_WAKE_IN_FLIGHT_TIMEOUT_MS;
      send("sendUsbWakeupSignal", {}, resp => {
        inputWakeInFlightUntil = 0;
        const finishedAt = Date.now();
        nextInputWakeAt = finishedAt + INPUT_WAKE_COOLDOWN_MS;
        if ("error" in resp) {
          if (finishedAt >= nextInputWakeErrorToastAt) {
            nextInputWakeErrorToastAt = finishedAt + INPUT_WAKE_ERROR_TOAST_COOLDOWN_MS;
            notifications.error(
              `Failed to send USB wakeup signal: ${formatWakeupError(resp.error)}`,
            );
          }
          return;
        }
        // Pull the latest USB state immediately so subsequent input flows
        // through without waiting for the next status poll interval.
        send("getUSBState", {}, stateResp => {
          if (!("error" in stateResp) && typeof stateResp.result === "string") {
            const nextState = stateResp.result as HidState["usbState"];
            useHidStore.getState().setUsbState(nextState);
            if (isUsbConfigured(nextState)) {
              nextInputWakeAt = 0;
            }
          }
        });
      });
    }
    return true;
  }, [send]);
}
