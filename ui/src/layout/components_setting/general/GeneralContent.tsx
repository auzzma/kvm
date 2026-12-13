import { useState, useEffect } from "react";
import { Button as AntdButton, Select } from "antd";
import { useReactAt } from 'i18n-auto-extractor/react';
import { isMobile } from "react-device-detect";

import { ConfirmDialog } from "@components/ConfirmDialog";

import { SettingsPageHeader } from "@components/Settings/SettingsPageheader";
import { Button } from "@components/Button";
import { useSettingsStore } from "@/hooks/stores";
import type { FullscreenMode } from "@/hooks/stores";
import {
  resetAllUiPreferences,
  setUiPreferencesStorageMode,
  type UiPreferencesStorageMode,
  useUiPreferencesStore,
} from "@/hooks/uiPreferences";
import { SettingsItem } from "@components/Settings/SettingsView";
import { ThemeMode, useTheme } from "@/layout/contexts/ThemeContext";
import { dark_font_style } from "@/layout/theme_color";
import notifications from "@/notifications";
import {
  isBuiltInLanguage,
  saveUILanguage,
  useApplyLanguage,
  useLanguagePacks,
} from "@/hooks/useLanguagePacks";
import LanguagePackManage from "./LanguagePackManage";

const { Option } = Select;


export default function SettingsGeneral() {
  const { $at } = useReactAt();

  // Theme and Language State
  const { themeMode, setThemeMode } = useTheme();
  const language = useSettingsStore(state => state.language);
  const setLanguage = useSettingsStore(state => state.setLanguage);
  const fullscreenMode = useSettingsStore(state => state.fullscreenMode);
  const setFullscreenMode = useSettingsStore(state => state.setFullscreenMode);
  const controlWithoutHdmi = useSettingsStore(state => state.controlWithoutHdmi);
  const setControlWithoutHdmi = useSettingsStore(state => state.setControlWithoutHdmi);

  const storageMode = useUiPreferencesStore(state => state.storageMode);
  const isSavingStorage = useUiPreferencesStore(state => state.saving);
  const isResetting = useUiPreferencesStore(state => state.resetting);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const noSignalControlLabel = $at("Keyboard and mouse without HDMI");
  const preferencesStorageLabel = $at("Preferences Storage");

  const [manageOpen, setManageOpen] = useState(false);
  const {
    packs,
    loading: packsLoading,
    refresh: refreshPacks,
  } = useLanguagePacks();

  const handleFullscreenModeChange = (value: string) => {
    setFullscreenMode(value as FullscreenMode);
  };

  const handleControlWithoutHdmiChange = (value: string) => {
    setControlWithoutHdmi(value === "on");
  };

  const handleStorageModeChange = async (value: string) => {
    const nextMode: UiPreferencesStorageMode = value === "device" ? "device" : "browser";
    const ok = await setUiPreferencesStorageMode(nextMode);
    if (!ok) {
      notifications.error($at("Failed to update preferences storage"));
      return;
    }
    notifications.success(
      nextMode === "device"
        ? $at("Preferences saved to KVM system")
        : $at("Switched to browser local storage"),
    );
  };

  const handleConfirmReset = async () => {
    const ok = await resetAllUiPreferences();
    setResetConfirmOpen(false);
    if (!ok) {
      notifications.error($at("Failed to reset UI preferences"));
      return;
    }
    notifications.success($at("UI preferences have been reset to defaults"));
  };

  // Language Change Handler
  const handleLanguageChange = (value: string) => {
    setLanguage(value);
    // Persist on the device so a browser without local storage opens in it too.
    void saveUILanguage(value).catch(() => {});
  };

  // One shared resolver for every surface that applies a language.
  const applyLanguage = useApplyLanguage();

  // A pack deleted somewhere else leaves a stale code behind. Only judge that
  // after the list has loaded: while it is still empty every uploaded language
  // would look missing and get bounced back to English.
  useEffect(() => {
    if (packsLoading || isBuiltInLanguage(language)) return;
    if (!packs.some(pack => pack.code === language)) setLanguage("en");
  }, [packsLoading, packs, language, setLanguage]);

  useEffect(() => {
    void applyLanguage(language);
  }, [language, applyLanguage]);

  // Theme Change Handler
  const handleThemeChange = (value: string) => {
    setThemeMode(value as ThemeMode);
  };

  // Language pack management replaces this page inside the settings area, the
  // same way the version page swaps its own content. Kept below every hook so
  // the hook order stays stable across the two views.
  if (manageOpen) {
    return (
      <LanguagePackManage
        packs={packs}
        loading={packsLoading}
        language={language}
        onBack={() => setManageOpen(false)}
        onRefresh={refreshPacks}
        onUse={code => {
          setLanguage(code);
          void saveUILanguage(code).catch(() => {});
          void applyLanguage(code);
        }}
      />
    );
  }
  return (
    <div className="space-y-4 pb-[50px]">
      <SettingsPageHeader
        title={$at("General")}
        description={$at("Configure device settings and update preferences")}
      />
      <div className="space-y-4">
        <SettingsItem
          title={$at("Theme")}
          description={$at("Choose your preferred color theme")}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`space-y-2 ${isMobile ? "w-full" : "w-[37%]"}`}>
            <Select
              value={themeMode}
              onChange={handleThemeChange}
              className={`!w-full !h-[36px]`}
            >
              <Option value="light" className={dark_font_style}>{$at('Light')}</Option>
              <Option value="dark" className={dark_font_style}>{$at('Dark')}</Option>
            </Select>
          </div>
        </SettingsItem>
      </div>

      <div className="space-y-4">
        <SettingsItem
          title={$at("Language")}
          description={$at("Choose your language")}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`space-y-2 ${isMobile ? "w-full" : "w-[37%]"}`}>
            <Select
              value={language}
              onChange={handleLanguageChange}
              className={`!w-full !h-[36px]`}
            >
              <Option value="en" className={dark_font_style}>{$at('English')}</Option>
              <Option value="zh" className={dark_font_style}>{$at('中文')}</Option>
              {packs.map(pack => (
                <Option key={pack.code} value={pack.code} className={dark_font_style}>
                  {`${pack.name} (${pack.code})`}
                </Option>
              ))}
            </Select>
          </div>
        </SettingsItem>
      </div>

      <div className="space-y-4">
        <SettingsItem
          title={$at("Language Packs")}
          description={$at("Upload and manage UI language packs")}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`space-y-2 ${isMobile ? "w-full" : "w-[37%]"}`}>
            <Button
              size="SM"
              theme="primary"
              fullWidth
              text={$at("Manage")}
              onClick={() => setManageOpen(true)}
            />
          </div>
        </SettingsItem>
      </div>

      <div className="space-y-4">
        <SettingsItem
          title={$at("Fullscreen Mode")}
          description={$at(
            "Choose how the fullscreen button behaves. Full page fullscreen is not supported on iOS, use Video Only there.",
          )}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`space-y-2 ${isMobile ? "w-full" : "w-[37%]"}`}>
            <Select
              value={fullscreenMode}
              onChange={handleFullscreenModeChange}
              className={`!w-full !h-[36px]`}
            >
              <Option value="page" className={dark_font_style}>{$at('Whole Page')}</Option>
              <Option value="video" className={dark_font_style}>{$at('Video Only')}</Option>
            </Select>
          </div>
        </SettingsItem>
      </div>

      <div className="space-y-4">
        <SettingsItem
          title={noSignalControlLabel}
          description={$at("Show a black No signal screen and keep keyboard and mouse controls available.")}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`space-y-2 ${isMobile ? "w-full" : "w-[37%]"}`}>
            <Select
              aria-label={noSignalControlLabel}
              value={controlWithoutHdmi ? "on" : "off"}
              onChange={handleControlWithoutHdmiChange}
              className={`!w-full !h-[36px]`}
            >
              <Option value="on" className={dark_font_style}>{$at("On")}</Option>
              <Option value="off" className={dark_font_style}>{$at("Off")}</Option>
            </Select>
          </div>
        </SettingsItem>
      </div>

      <div className="space-y-4">
        <SettingsItem
          title={preferencesStorageLabel}
          description={$at(
            "Choose whether interface and control preferences are saved locally in this browser or synced to the KVM system. Force HTTP connection always stays per-browser.",
          )}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`space-y-2 ${isMobile ? "w-full" : "w-[37%]"}`}>
            <Select
              aria-label={preferencesStorageLabel}
              value={storageMode}
              loading={isSavingStorage}
              disabled={isSavingStorage || isResetting}
              onChange={handleStorageModeChange}
              className={`!w-full !h-[36px]`}
            >
              <Option value="browser" className={dark_font_style}>{$at("Browser Local")}</Option>
              <Option value="device" className={dark_font_style}>{$at("KVM System")}</Option>
            </Select>
          </div>
        </SettingsItem>
      </div>

      <div className="space-y-4">
        <SettingsItem
          title={$at("Reset UI Preferences")}
          description={$at(
            "Reset browser and KVM-saved interface preferences (including temporary zoom and stats panel state) to defaults. Network, password, USB, and macro settings are not affected.",
          )}
          className={`${isMobile ? "w-full flex-col" : ""}`}
        >
          <div className={`${isMobile ? "w-full" : "w-[37%] flex justify-end"}`}>
            <AntdButton
              danger
              loading={isResetting}
              disabled={isSavingStorage || isResetting}
              onClick={() => setResetConfirmOpen(true)}
              className={isMobile ? "!w-full !h-[36px]" : "!h-[36px]"}
            >
              {$at("Reset to Defaults")}
            </AntdButton>
          </div>
        </SettingsItem>
      </div>

      <ConfirmDialog
        open={resetConfirmOpen}
        onClose={() => setResetConfirmOpen(false)}
        title={$at("Reset UI Preferences?")}
        description={$at(
          "This will clear custom UI preferences stored in both this browser and the KVM system, and restore them to initial defaults. Device network, password, USB, and macro settings will not be changed.",
        )}
        variant="danger"
        confirmText={$at("Reset to Defaults")}
        cancelText={$at("Cancel")}
        onConfirm={handleConfirmReset}
        isConfirming={isResetting}
      />
    </div>
  );
}
