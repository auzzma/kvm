import { useEffect } from "react";
import { create } from "zustand";

import api from "@/api";
import { DEVICE_API } from "@/ui.config";
import {
  type FullscreenMode,
  type KeyboardLedSync,
  useHidStore,
  useSettingsStore,
  useUiStore,
} from "@/hooks/stores";

export type UiPreferencesStorageMode = "browser" | "device";

export interface UiPreferencesData {
  theme: "light" | "dark";
  language: string;
  fullscreenMode: FullscreenMode;
  controlWithoutHdmi: boolean;
  barsPinned: boolean;
  mobileToolsHidden: boolean;
  isCursorHidden: boolean;
  mouseMode: "absolute" | "relative";
  mouseSensitivity: number;
  scrollThrottling: number;
  invertScroll: boolean;
  keyboardLedSync: KeyboardLedSync;
  showPressedKeys: boolean;
  swapCommandControl: boolean;
  isolateBrowserShortcuts: boolean;
  actionBarCtrlAltDel: boolean;
  overrideCtrlV: boolean;
  pasteShortcutEnabled: boolean;
  pasteShortcut: string;
  ocrShortcutEnabled: boolean;
  ocrShortcut: string;
  allowTapToOpenVirtualKeyboard: boolean;
  touchGestureEnabled: boolean;
  videoSaturation: number;
  videoBrightness: number;
  videoContrast: number;
  audioVolume: number;
  audioMuted: boolean;
  debugMode: boolean;
}

interface UiPreferencesApiResponse {
  enabled: boolean;
  data?: Partial<Record<keyof UiPreferencesData, unknown>>;
}

interface UiPreferencesStoreState {
  storageMode: UiPreferencesStorageMode;
  loaded: boolean;
  saving: boolean;
  resetting: boolean;
}

export const DEFAULT_UI_PREFERENCES: UiPreferencesData = {
  theme: "light",
  language: "en",
  fullscreenMode: "page",
  controlWithoutHdmi: false,
  barsPinned: false,
  mobileToolsHidden: false,
  isCursorHidden: false,
  mouseMode: "absolute",
  mouseSensitivity: 1.0,
  scrollThrottling: 0,
  invertScroll: false,
  keyboardLedSync: "host",
  showPressedKeys: true,
  swapCommandControl: false,
  isolateBrowserShortcuts: true,
  actionBarCtrlAltDel: false,
  overrideCtrlV: false,
  pasteShortcutEnabled: true,
  pasteShortcut: "Ctrl+V",
  ocrShortcutEnabled: true,
  ocrShortcut: "Ctrl+C",
  allowTapToOpenVirtualKeyboard: true,
  touchGestureEnabled: true,
  videoSaturation: 1.0,
  videoBrightness: 1.0,
  videoContrast: 1.0,
  audioVolume: 1,
  audioMuted: false,
  debugMode: import.meta.env.DEV,
};

export const THEME_APPLY_EVENT = "kvm-theme-apply";
export const THEME_USER_CHANGE_EVENT = "kvm-theme-user-change";
export const AUDIO_PREF_APPLY_EVENT = "kvm-audio-pref-apply";
export const AUDIO_PREF_USER_CHANGE_EVENT = "kvm-audio-pref-user-change";
export const VIEW_STATE_RESET_EVENT = "kvm-view-state-reset";

const VIEW_STATE_STORAGE_KEY = "videoViewState";
const STATS_OPEN_GROUPS_STORAGE_KEY = "connectionStatsOpenGroups";
const TAP_KEYBOARD_STORAGE_KEY = "allow-tap-to-open-virtual-keyboard";
const AUTO_SYNC_DEBOUNCE_MS = 500;

export const useUiPreferencesStore = create<UiPreferencesStoreState>()(() => ({
  storageMode: "browser",
  loaded: false,
  saving: false,
  resetting: false,
}));

let isHydratingOrResetting = false;
let lastSyncedSnapshot = "";
let syncTimerId: number | null = null;

function cancelPendingAutoSync() {
  if (syncTimerId !== null) {
    window.clearTimeout(syncTimerId);
    syncTimerId = null;
  }
}

function safeGetLocalStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetLocalStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota/private mode errors.
  }
}

function safeRemoveLocalStorage(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore private mode errors.
  }
}

function readAudioVolume(): number {
  const parsed = Number.parseFloat(safeGetLocalStorage("audioVolume") ?? "1");
  if (!Number.isFinite(parsed)) return 1;
  return Math.max(0, Math.min(1, parsed));
}

function readAudioMuted(): boolean {
  return safeGetLocalStorage("audioMuted") === "true";
}

function readTheme(): "light" | "dark" {
  return safeGetLocalStorage("theme") === "dark" ? "dark" : "light";
}

export function collectCurrentUiPreferences(): UiPreferencesData {
  const settings = useSettingsStore.getState();
  const ui = useUiStore.getState();
  const hid = useHidStore.getState();

  return {
    theme: readTheme(),
    language: settings.language === "zh" ? "zh" : "en",
    fullscreenMode: settings.fullscreenMode === "video" ? "video" : "page",
    controlWithoutHdmi: Boolean(settings.controlWithoutHdmi),
    barsPinned: Boolean(ui.barsPinned),
    mobileToolsHidden: Boolean(ui.mobileToolsHidden),
    isCursorHidden: Boolean(settings.isCursorHidden),
    mouseMode: settings.mouseMode === "relative" ? "relative" : "absolute",
    mouseSensitivity: Number.isFinite(settings.mouseSensitivity) ? settings.mouseSensitivity : 1.0,
    scrollThrottling: Number.isFinite(settings.scrollThrottling) ? settings.scrollThrottling : 0,
    invertScroll: Boolean(settings.invertScroll),
    keyboardLedSync: settings.keyboardLedSync === "browser" ? "browser" : "host",
    showPressedKeys: Boolean(settings.showPressedKeys),
    swapCommandControl: Boolean(settings.swapCommandControl),
    isolateBrowserShortcuts: Boolean(settings.isolateBrowserShortcuts),
    actionBarCtrlAltDel: Boolean(settings.actionBarCtrlAltDel),
    overrideCtrlV: Boolean(settings.overrideCtrlV),
    pasteShortcutEnabled: Boolean(settings.pasteShortcutEnabled),
    pasteShortcut: typeof settings.pasteShortcut === "string" ? settings.pasteShortcut : "Ctrl+V",
    ocrShortcutEnabled: Boolean(settings.ocrShortcutEnabled),
    ocrShortcut: typeof settings.ocrShortcut === "string" ? settings.ocrShortcut : "Ctrl+C",
    allowTapToOpenVirtualKeyboard: Boolean(hid.allowTapToOpenVirtualKeyboard),
    touchGestureEnabled: Boolean(settings.touchGestureEnabled),
    videoSaturation: Number.isFinite(settings.videoSaturation) ? settings.videoSaturation : 1.0,
    videoBrightness: Number.isFinite(settings.videoBrightness) ? settings.videoBrightness : 1.0,
    videoContrast: Number.isFinite(settings.videoContrast) ? settings.videoContrast : 1.0,
    audioVolume: readAudioVolume(),
    audioMuted: readAudioMuted(),
    debugMode: Boolean(settings.debugMode),
  };
}

function applyUiPreferences(raw: Partial<Record<keyof UiPreferencesData, unknown>>) {
  isHydratingOrResetting = true;
  try {
    const settingsPatch: Partial<ReturnType<typeof useSettingsStore.getState>> = {};
    const uiPatch: Partial<ReturnType<typeof useUiStore.getState>> = {};

    if (raw.language === "en" || raw.language === "zh") {
      settingsPatch.language = raw.language;
    }
    if (raw.fullscreenMode === "page" || raw.fullscreenMode === "video") {
      settingsPatch.fullscreenMode = raw.fullscreenMode;
    }
    if (typeof raw.controlWithoutHdmi === "boolean") {
      settingsPatch.controlWithoutHdmi = raw.controlWithoutHdmi;
    }
    if (typeof raw.isCursorHidden === "boolean") {
      settingsPatch.isCursorHidden = raw.isCursorHidden;
    }
    if (raw.mouseMode === "absolute" || raw.mouseMode === "relative") {
      settingsPatch.mouseMode = raw.mouseMode;
    }
    if (typeof raw.mouseSensitivity === "number" && Number.isFinite(raw.mouseSensitivity)) {
      settingsPatch.mouseSensitivity = raw.mouseSensitivity;
    }
    if (typeof raw.scrollThrottling === "number" && Number.isFinite(raw.scrollThrottling)) {
      settingsPatch.scrollThrottling = raw.scrollThrottling;
    }
    if (typeof raw.invertScroll === "boolean") {
      settingsPatch.invertScroll = raw.invertScroll;
    }
    if (raw.keyboardLedSync === "host" || raw.keyboardLedSync === "browser") {
      settingsPatch.keyboardLedSync = raw.keyboardLedSync;
    }
    if (typeof raw.showPressedKeys === "boolean") {
      settingsPatch.showPressedKeys = raw.showPressedKeys;
    }
    if (typeof raw.swapCommandControl === "boolean") {
      settingsPatch.swapCommandControl = raw.swapCommandControl;
    }
    if (typeof raw.isolateBrowserShortcuts === "boolean") {
      settingsPatch.isolateBrowserShortcuts = raw.isolateBrowserShortcuts;
    }
    if (typeof raw.actionBarCtrlAltDel === "boolean") {
      settingsPatch.actionBarCtrlAltDel = raw.actionBarCtrlAltDel;
    }
    if (typeof raw.overrideCtrlV === "boolean") {
      settingsPatch.overrideCtrlV = raw.overrideCtrlV;
    }
    if (typeof raw.pasteShortcutEnabled === "boolean") {
      settingsPatch.pasteShortcutEnabled = raw.pasteShortcutEnabled;
    }
    if (typeof raw.pasteShortcut === "string" && raw.pasteShortcut.length > 0 && raw.pasteShortcut.length <= 64) {
      settingsPatch.pasteShortcut = raw.pasteShortcut;
    }
    if (typeof raw.ocrShortcutEnabled === "boolean") {
      settingsPatch.ocrShortcutEnabled = raw.ocrShortcutEnabled;
    }
    if (typeof raw.ocrShortcut === "string" && raw.ocrShortcut.length > 0 && raw.ocrShortcut.length <= 64) {
      settingsPatch.ocrShortcut = raw.ocrShortcut;
    }
    if (typeof raw.touchGestureEnabled === "boolean") {
      settingsPatch.touchGestureEnabled = raw.touchGestureEnabled;
    }
    if (typeof raw.videoSaturation === "number" && Number.isFinite(raw.videoSaturation)) {
      settingsPatch.videoSaturation = raw.videoSaturation;
    }
    if (typeof raw.videoBrightness === "number" && Number.isFinite(raw.videoBrightness)) {
      settingsPatch.videoBrightness = raw.videoBrightness;
    }
    if (typeof raw.videoContrast === "number" && Number.isFinite(raw.videoContrast)) {
      settingsPatch.videoContrast = raw.videoContrast;
    }
    if (typeof raw.debugMode === "boolean") {
      settingsPatch.debugMode = raw.debugMode;
    }

    if (Object.keys(settingsPatch).length > 0) {
      useSettingsStore.setState(settingsPatch);
    }

    if (typeof raw.barsPinned === "boolean") {
      uiPatch.barsPinned = raw.barsPinned;
    }
    if (typeof raw.mobileToolsHidden === "boolean") {
      uiPatch.mobileToolsHidden = raw.mobileToolsHidden;
    }
    if (Object.keys(uiPatch).length > 0) {
      useUiStore.setState(uiPatch);
    }

    if (typeof raw.allowTapToOpenVirtualKeyboard === "boolean") {
      useHidStore.getState().setAllowTapToOpenVirtualKeyboard(raw.allowTapToOpenVirtualKeyboard);
    }

    if (raw.theme === "light" || raw.theme === "dark") {
      safeSetLocalStorage("theme", raw.theme);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(raw.theme);
      document.documentElement.setAttribute("data-theme", raw.theme);
      window.dispatchEvent(new CustomEvent(THEME_APPLY_EVENT, { detail: raw.theme }));
    }

    let audioChanged = false;
    let nextVolume = readAudioVolume();
    let nextMuted = readAudioMuted();
    if (typeof raw.audioVolume === "number" && Number.isFinite(raw.audioVolume)) {
      nextVolume = Math.max(0, Math.min(1, raw.audioVolume));
      safeSetLocalStorage("audioVolume", String(nextVolume));
      audioChanged = true;
    }
    if (typeof raw.audioMuted === "boolean") {
      nextMuted = raw.audioMuted;
      safeSetLocalStorage("audioMuted", String(nextMuted));
      audioChanged = true;
    }
    if (audioChanged) {
      window.dispatchEvent(
        new CustomEvent(AUDIO_PREF_APPLY_EVENT, {
          detail: { volume: nextVolume, muted: nextMuted },
        }),
      );
    }
  } finally {
    isHydratingOrResetting = false;
  }
}

export async function loadUiPreferencesFromDevice(): Promise<void> {
  try {
    const resp = await api.GET(`${DEVICE_API}/device/ui-preferences`);
    if (!resp.ok) {
      useUiPreferencesStore.setState({ loaded: true });
      return;
    }

    const payload = (await resp.json()) as UiPreferencesApiResponse;
    const mode: UiPreferencesStorageMode = payload.enabled ? "device" : "browser";

    if (payload.enabled && payload.data && Object.keys(payload.data).length > 0) {
      applyUiPreferences(payload.data);
    }

    lastSyncedSnapshot = payload.enabled
      ? JSON.stringify(collectCurrentUiPreferences())
      : "";

    useUiPreferencesStore.setState({
      storageMode: mode,
      loaded: true,
    });
  } catch (err) {
    console.warn("Failed to load UI preferences from device:", err);
    useUiPreferencesStore.setState({ loaded: true });
  }
}

export async function setUiPreferencesStorageMode(
  mode: UiPreferencesStorageMode,
): Promise<boolean> {
  cancelPendingAutoSync();
  useUiPreferencesStore.setState({ saving: true });

  try {
    if (mode === "device") {
      // Switching Browser Local -> KVM System writes current browser habits
      // directly into the KVM device config.
      const data = collectCurrentUiPreferences();
      const resp = await api.POST(`${DEVICE_API}/device/ui-preferences`, {
        enabled: true,
        data,
      });
      if (!resp.ok) {
        return false;
      }
      lastSyncedSnapshot = JSON.stringify(data);
      useUiPreferencesStore.setState({ storageMode: "device", loaded: true });
      return true;
    }

    const resp = await api.POST(`${DEVICE_API}/device/ui-preferences`, {
      enabled: false,
      data: {},
    });
    if (!resp.ok) {
      return false;
    }
    lastSyncedSnapshot = "";
    useUiPreferencesStore.setState({ storageMode: "browser", loaded: true });
    return true;
  } catch (err) {
    console.error("Failed to update UI preferences storage mode:", err);
    return false;
  } finally {
    useUiPreferencesStore.setState({ saving: false });
  }
}

export async function resetAllUiPreferences(): Promise<boolean> {
  cancelPendingAutoSync();
  useUiPreferencesStore.setState({ resetting: true });

  try {
    const resp = await api.DELETE(`${DEVICE_API}/device/ui-preferences`);
    if (!resp.ok) {
      return false;
    }

    // Clear transient browser-only states as well as browser UI preference keys,
    // while keeping transport override (forceHttp) and hardware settings intact.
    safeRemoveLocalStorage(VIEW_STATE_STORAGE_KEY);
    safeRemoveLocalStorage(STATS_OPEN_GROUPS_STORAGE_KEY);
    safeRemoveLocalStorage(TAP_KEYBOARD_STORAGE_KEY);
    safeRemoveLocalStorage("theme");
    safeRemoveLocalStorage("audioVolume");
    safeRemoveLocalStorage("audioMuted");

    applyUiPreferences(DEFAULT_UI_PREFERENCES);
    window.dispatchEvent(new Event(VIEW_STATE_RESET_EVENT));

    lastSyncedSnapshot = "";
    useUiPreferencesStore.setState({
      storageMode: "browser",
      loaded: true,
    });
    return true;
  } catch (err) {
    console.error("Failed to reset UI preferences:", err);
    return false;
  } finally {
    useUiPreferencesStore.setState({ resetting: false });
  }
}

function scheduleAutoSyncToDevice() {
  if (isHydratingOrResetting) return;
  const { storageMode, loaded } = useUiPreferencesStore.getState();
  if (!loaded || storageMode !== "device") return;

  const currentData = collectCurrentUiPreferences();
  const nextSnapshot = JSON.stringify(currentData);
  if (nextSnapshot === lastSyncedSnapshot) return;

  cancelPendingAutoSync();
  syncTimerId = window.setTimeout(async () => {
    syncTimerId = null;
    if (isHydratingOrResetting) return;
    if (useUiPreferencesStore.getState().storageMode !== "device") return;

    const latestData = collectCurrentUiPreferences();
    const latestSnapshot = JSON.stringify(latestData);
    if (latestSnapshot === lastSyncedSnapshot) return;

    try {
      const resp = await api.POST(`${DEVICE_API}/device/ui-preferences`, {
        enabled: true,
        data: latestData,
      });
      if (resp.ok) {
        lastSyncedSnapshot = latestSnapshot;
      }
    } catch (err) {
      console.warn("Failed to auto-sync UI preferences to device:", err);
    }
  }, AUTO_SYNC_DEBOUNCE_MS);
}

export function useUiPreferencesAutoSync() {
  useEffect(() => {
    const unsubSettings = useSettingsStore.subscribe(() => {
      scheduleAutoSyncToDevice();
    });
    const unsubUi = useUiStore.subscribe(() => {
      scheduleAutoSyncToDevice();
    });
    const unsubHid = useHidStore.subscribe(() => {
      scheduleAutoSyncToDevice();
    });

    const handleUserChange = () => {
      scheduleAutoSyncToDevice();
    };
    window.addEventListener(THEME_USER_CHANGE_EVENT, handleUserChange);
    window.addEventListener(AUDIO_PREF_USER_CHANGE_EVENT, handleUserChange);

    return () => {
      cancelPendingAutoSync();
      unsubSettings();
      unsubUi();
      unsubHid();
      window.removeEventListener(THEME_USER_CHANGE_EVENT, handleUserChange);
      window.removeEventListener(AUDIO_PREF_USER_CHANGE_EVENT, handleUserChange);
    };
  }, []);
}
