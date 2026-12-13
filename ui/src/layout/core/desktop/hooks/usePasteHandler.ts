import { useCallback, useEffect, useMemo, useRef } from "react";

import { useJsonRpc } from "@/hooks/useJsonRpc";
import { useSettingsStore, useHidStore, useUiStore } from "@/hooks/stores";
import { isUsbConfigured } from "@/hooks/usbState";
import { useWakeUsbOnInput } from "@/hooks/useUsbWakeup";
import { keys, modifiers } from "@/keyboardMappings";
import { chars, resolveKeyboardLayoutKey } from "@/keyboardLayouts";
import notifications from "@/notifications";
import { eventMatchesShortcut } from "@/utils/shortcuts";
import { formFactorCharOverrides } from "@/keyboardFormFactor";

// Module-level mutex so concurrent shortcut/paste events can never interleave
// HID keystrokes (e.g. turning "123456" into "1122344566").
let pasteInFlight = false;

const PASTE_CAPTURE_TARGET_ID = "pasteCaptureTarget";
const VIDEO_FOCUS_TRAP_ID = "videoFocusTrap";

function isHiddenPasteCaptureElement(el: HTMLElement | null, pasteCaptureRef?: React.RefObject<HTMLTextAreaElement>) {
  if (!el) return false;
  return el.id === PASTE_CAPTURE_TARGET_ID || el === pasteCaptureRef?.current;
}

export const usePasteHandler = (pasteCaptureRef?: React.RefObject<HTMLTextAreaElement>) => {
  const [send] = useJsonRpc();
  const wakeUsbOnInput = useWakeUsbOnInput();
  const pasteShortcutEnabled = useSettingsStore(state => state.pasteShortcutEnabled);
  const pasteShortcut = useSettingsStore(state => state.pasteShortcut);
  const keyboardLayout = useSettingsStore(state => state.keyboardLayout);
  const setKeyboardLayout = useSettingsStore(state => state.setKeyboardLayout);
  const debugMode = useSettingsStore(state => state.debugMode);
  const isReinitializingGadget = useHidStore(state => state.isReinitializingGadget);
  const disableVideoFocusTrap = useUiStore(state => state.disableVideoFocusTrap);
  const setDisableVideoFocusTrap = useUiStore(state => state.setDisableVideoFocusTrap);
  const focusTrapPrevRef = useRef<boolean | null>(null);
  const focusTrapRestoreTimerRef = useRef<number | null>(null);

  const log = useCallback((...args: unknown[]) => {
    if (!debugMode) return;
    console.debug("[override-ctrlv]", ...args);
  }, [debugMode]);

  const normalizedKeyboardLayout = resolveKeyboardLayoutKey(keyboardLayout);
  const safeKeyboardLayout = normalizedKeyboardLayout ?? "en_US";

  const keyboardFormFactor = useSettingsStore(state => state.keyboardFormFactor);

  // Characters belong to the layout, but a few of them are spelled by the board:
  // an Apple JIS board has no Windows yen key, so the structure re-points the
  // three characters that key inserts. Empty for every other form factor, which
  // leaves the layout map untouched.
  const layoutChars = useMemo(
    () => ({
      ...chars[safeKeyboardLayout],
      ...formFactorCharOverrides(keyboardFormFactor),
    }),
    [safeKeyboardLayout, keyboardFormFactor],
  );

  const restoreFocusTrapNow = useCallback(() => {
    if (focusTrapRestoreTimerRef.current !== null) {
      clearTimeout(focusTrapRestoreTimerRef.current);
      focusTrapRestoreTimerRef.current = null;
    }
    if (focusTrapPrevRef.current === null) return;
    setDisableVideoFocusTrap(focusTrapPrevRef.current);
    focusTrapPrevRef.current = null;
  }, [setDisableVideoFocusTrap]);

  const scheduleFocusTrapRestore = useCallback((delayMs: number) => {
    if (focusTrapRestoreTimerRef.current !== null) {
      clearTimeout(focusTrapRestoreTimerRef.current);
    }
    focusTrapRestoreTimerRef.current = window.setTimeout(() => {
      restoreFocusTrapNow();
    }, delayMs);
  }, [restoreFocusTrapNow]);

  const ensureFocusTrapPaused = useCallback(() => {
    const didChange = !disableVideoFocusTrap;
    if (focusTrapPrevRef.current === null) {
      focusTrapPrevRef.current = disableVideoFocusTrap;
    }
    if (!disableVideoFocusTrap) {
      setDisableVideoFocusTrap(true);
    }
    scheduleFocusTrapRestore(1200);
    return didChange;
  }, [disableVideoFocusTrap, scheduleFocusTrapRestore, setDisableVideoFocusTrap]);

  useEffect(() => {
    return () => restoreFocusTrapNow();
  }, [restoreFocusTrapNow]);

  const getInvalidCharacters = useCallback((txt: string) => {
    return [
      ...new Set(
        // @ts-expect-error Intl.Segmenter is not fully typed in all envs
        [...new Intl.Segmenter().segment(txt)].map(x => x.segment).filter(ch => !layoutChars?.[ch]),
      ),
    ];
  }, [layoutChars]);

  const sendReport = useCallback((reportKeys: number[], modifier: number) => {
    return new Promise<void>((resolve, reject) => {
      send("keyboardReport", { keys: reportKeys, modifier }, params => {
        if ("error" in params) return reject(params.error as unknown as Error);
        resolve();
      });
    });
  }, [send]);

  const sendTextViaHID = useCallback(async (t: string) => {
    for (const ch of t) {
      const mapping = layoutChars[ch];
      if (!mapping || !mapping.key) continue;
      const { key, shift, altRight, deadKey, accentKey } = mapping;
      const keyz = [keys[key]];
      const modz = [(shift ? modifiers["ShiftLeft"] : 0) | (altRight ? modifiers["AltRight"] : 0)];
      if (deadKey) {
        keyz.push(keys["Space"]);
        modz.push(0);
      }
      if (accentKey) {
        keyz.unshift(keys[accentKey.key as keyof typeof keys]);
        modz.unshift(((accentKey.shift ? modifiers["ShiftLeft"] : 0) | (accentKey.altRight ? modifiers["AltRight"] : 0)));
      }
      for (const [index, kei] of keyz.entries()) {
        await sendReport([kei], modz[index]);
        await sendReport([], 0);
      }
    }
  }, [sendReport, layoutChars]);

  const sendTextToRemote = useCallback(async (txt: string) => {
    if (!txt) return;
    if (pasteInFlight) {
      log("blocked: paste already in flight");
      return;
    }

    const invalid = getInvalidCharacters(txt);
    if (invalid.length > 0) {
      notifications.error(`Invalid characters: ${invalid.join(", ")}`);
      log("invalid chars", invalid, { safeKeyboardLayout, normalizedKeyboardLayout, keyboardLayout });
      restoreFocusTrapNow();
      return;
    }

    if (isReinitializingGadget) {
      log("blocked: isReinitializingGadget");
      restoreFocusTrapNow();
      return;
    }

    const { usbEmulationEnabled, usbKeyboardEnabled, usbState } = useHidStore.getState();
    if (!usbEmulationEnabled || !usbKeyboardEnabled) {
      log("blocked: keyboard disabled");
      restoreFocusTrapNow();
      return;
    }

    if (wakeUsbOnInput("keyboard")) {
      log("waking USB before paste");
      restoreFocusTrapNow();
      return;
    }

    if (!isUsbConfigured(usbState)) {
      log("blocked: usb not configured", usbState);
      restoreFocusTrapNow();
      return;
    }

    pasteInFlight = true;
    try {
      await sendTextViaHID(txt);
      notifications.success(`Pasted: "${txt}"`);
      log("sent text", { length: txt.length });
    } catch (err) {
      notifications.error("Failed to paste text");
      log("send failed", err);
    } finally {
      pasteInFlight = false;
      restoreFocusTrapNow();
    }
  }, [getInvalidCharacters, isReinitializingGadget, keyboardLayout, log, normalizedKeyboardLayout, restoreFocusTrapNow, safeKeyboardLayout, sendTextViaHID, wakeUsbOnInput]);

  useEffect(() => {
    send("getKeyboardLayout", {}, resp => {
      if ("error" in resp) {
        log("getKeyboardLayout error", resp.error);
        return;
      }
      setKeyboardLayout(resp.result as string);
      log("getKeyboardLayout ok", resp.result);
    });
  }, [log, send, setKeyboardLayout]);

  useEffect(() => {
    if (!pasteShortcutEnabled) return;

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (!pasteShortcutEnabled) return;
      if (!eventMatchesShortcut(e, pasteShortcut)) return;
      if (isReinitializingGadget) return;

      const activeElement = document.activeElement as HTMLElement | null;
      const isUserEditable =
        !!activeElement
        && !isHiddenPasteCaptureElement(activeElement, pasteCaptureRef)
        && (activeElement.tagName === "INPUT"
          || activeElement.tagName === "TEXTAREA"
          || activeElement.isContentEditable);
      if (isUserEditable) return;

      if (e.repeat || pasteInFlight) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      const canReadClipboardApi =
        window.isSecureContext && typeof navigator.clipboard?.readText === "function";

      if (canReadClipboardApi) {
        // Prevent the browser's native paste event synchronously so we never
        // fire both navigator.clipboard.readText() and <textarea onPaste> at once.
        e.preventDefault();
        e.stopPropagation();
        void (async () => {
          try {
            const txt = await navigator.clipboard.readText();
            log("clipboard.readText ok", { length: txt.length });
            if (txt) {
              await sendTextToRemote(txt);
            }
          } catch (err) {
            log("clipboard.readText failed", err);
            notifications.error("Failed to read clipboard. Please allow clipboard permission or use the Clipboard panel.");
          }
        })();
        return;
      }

      // Non-secure HTTP fallback: keep the browser's native paste event alive,
      // stop propagation so useKeyboardEvents does not forward Ctrl+V to the host,
      // and focus the textarea inside FocusTrap synchronously so focus-trap does
      // not yank focus away before the first paste event fires.
      e.stopPropagation();
      const target =
        (document.getElementById(PASTE_CAPTURE_TARGET_ID) as HTMLTextAreaElement | null)
        ?? pasteCaptureRef?.current;
      if (!target) {
        log("pasteCaptureTarget missing");
        return;
      }
      if (target.id !== PASTE_CAPTURE_TARGET_ID) {
        ensureFocusTrapPaused();
      }
      target.value = "";
      target.focus();
    };

    const onDocumentPaste = (e: ClipboardEvent) => {
      if (!pasteShortcutEnabled || isReinitializingGadget) return;
      const canReadClipboardApi =
        window.isSecureContext && typeof navigator.clipboard?.readText === "function";
      if (canReadClipboardApi) return;

      const target = (e.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
      const isUserEditable =
        !!target
        && !isHiddenPasteCaptureElement(target, pasteCaptureRef)
        && (target.tagName === "INPUT"
          || target.tagName === "TEXTAREA"
          || target.isContentEditable);
      if (isUserEditable) return;

      e.preventDefault();
      e.stopPropagation();
      const txt = e.clipboardData?.getData("text") || "";
      const captureTarget =
        (document.getElementById(PASTE_CAPTURE_TARGET_ID) as HTMLTextAreaElement | null)
        ?? pasteCaptureRef?.current;
      if (captureTarget) {
        captureTarget.value = "";
      }
      (document.getElementById(VIDEO_FOCUS_TRAP_ID) as HTMLElement | null)?.focus();

      void sendTextToRemote(txt);
    };

    document.addEventListener("keydown", onKeyDownCapture, { capture: true });
    document.addEventListener("paste", onDocumentPaste);
    return () => {
      document.removeEventListener("keydown", onKeyDownCapture, { capture: true });
      document.removeEventListener("paste", onDocumentPaste);
    };
  }, [ensureFocusTrapPaused, isReinitializingGadget, log, pasteShortcutEnabled, pasteShortcut, pasteCaptureRef, sendTextToRemote]);

  // Native HTTP paste is captured once by onDocumentPaste above; keep this
  // callback as a no-op so the fallback textarea never double-sends.
  const handleGlobalPaste = useCallback((_e: React.ClipboardEvent<HTMLTextAreaElement> | ClipboardEvent) => {
    void _e;
  }, []);

  return {
    handleGlobalPaste,
    pasteShortcutEnabled,
  };
};
