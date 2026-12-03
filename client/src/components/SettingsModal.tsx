import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../utils/api';
import LogsModal from './LogsModal';
import LanguageModal from './LanguageModal';
import Modal from './Modal';
import { getLanguageState, LanguageState } from '../i18n';
import { AUTO_LANGUAGE, findLanguage } from '../config/languages';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLogout: () => void;
}

function SettingsModal({ isOpen, onClose, onLogout }: SettingsModalProps) {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(false);
  const [showLogsModal, setShowLogsModal] = useState<boolean>(false);
  const [showLanguageModal, setShowLanguageModal] = useState<boolean>(false);
  const [languageState, setLanguageState] = useState<LanguageState | null>(null);
  const [downloadFolder, setDownloadFolder] = useState<string | null>(null);
  const [popoutTheme, setPopoutTheme] = useState<Pick<PopoutThemeState, 'mode' | 'defaultTheme'> | null>(null);

  useEffect(() => {
    if (isOpen) {
      fetchAccountInfo();
      fetchAlwaysOnTopSetting();
      window.electronDownloads?.getFolder().then(setDownloadFolder).catch(() => undefined);
      // Live while open, so a switch made in the pop-out shows up here.
      const epub = window.electronEpub;
      if (epub) {
        const unsubscribe = epub.onPopoutTheme(setPopoutTheme);
        epub.getPopoutTheme().then(setPopoutTheme).catch(() => undefined);
        return unsubscribe;
      }
    }
  }, [isOpen]);



  // Also refresh after the picker closes, so the summary line stays accurate.
  useEffect(() => {
    if (isOpen && !showLanguageModal) {
      fetchAppLanguage();
    }
  }, [isOpen, showLanguageModal, i18n.language]);

  // "Svenska" for an explicit choice, "Follows the system · Svenska" otherwise.
  const activeLanguage = findLanguage(languageState?.resolved ?? i18n.language);
  const activeName = activeLanguage?.nativeName ?? languageState?.resolved ?? i18n.language;
  const languageSummary =
    languageState?.mode === AUTO_LANGUAGE
      ? t('language.autoResolved', { language: activeName })
      : activeName;

  const fetchAccountInfo = async () => {
    try {
      setLoading(true);
      const response = await api.get('/account');
      setEmail(response.data.email);
    } catch (error) {
      console.error('Failed to fetch account info:', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchAlwaysOnTopSetting = async () => {
    try {
      if (window.electronWindow) {
        const isOnTop = await window.electronWindow.isAlwaysOnTop();
        setAlwaysOnTop(isOnTop);
      }
    } catch (error) {
      console.error('Failed to fetch always on top setting:', error);
    }
  };
  
  const fetchAppLanguage = async () => {
    try {
      setLanguageState(await getLanguageState());
    } catch (error) {
      console.error('Failed to fetch app language setting:', error);
    }
  };

  const handleAlwaysOnTopToggle = async () => {
    try {
      if (window.electronWindow) {
        const newValue = !alwaysOnTop;
        await window.electronWindow.setAlwaysOnTop(newValue);
        setAlwaysOnTop(newValue);
      }
    } catch (error) {
      console.error('Failed to toggle always on top:', error);
    }
  };
  
  if (!isOpen) return null;

  const sectionLabel = 'mb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#9CA3AF]';
  const group = 'flex flex-col rounded-[10px] bg-white/[0.04]';
  const divider = <div aria-hidden="true" className="h-px bg-white/[0.06] mx-3.5" />;
  const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#FF5100] focus-visible:outline-offset-2';
  // Segmented control for the pop-out theme rows.
  const segmented = <T extends string>(label: string, value: T | undefined, options: { value: T; label: string }[], onSelect: (value: T) => void) => (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 p-0.5 rounded-[8px] bg-white/[0.06]">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onSelect(option.value)}
            className={`h-7 px-3 rounded-[6px] text-[12px] font-medium transition-colors ${focusRing} ${selected ? 'bg-white/[0.14] text-white' : 'text-[#9CA3AF] hover:text-white'}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
  const savePopoutTheme = (patch: { mode?: 'dynamic' | 'static'; defaultTheme?: 'light' | 'dark' }) => {
    window.electronEpub?.setPopoutThemeSettings(patch).then(setPopoutTheme).catch(() => undefined);
  };
  const isStatic = popoutTheme?.mode === 'static';
  const linkRow = `w-full flex items-center gap-3 px-3.5 py-3 text-left text-[13px] text-[#E5E7EB] rounded-[10px] hover:bg-white/[0.04] transition-colors ${focusRing}`;

  return (
    <>
    <Modal isOpen={isOpen} onClose={onClose} title={t('settings.title')} maxWidth="max-w-[440px]">
      <div className="flex flex-col gap-5">

        {/* Account */}
        <section>
          <h3 className={sectionLabel}>{t('settings.account')}</h3>
          <div className="flex items-center gap-3 px-3.5 py-3 rounded-[10px] bg-white/[0.04]">
            <span className="flex-1 min-w-0 truncate text-[13px] text-[#D1D5DB]" title={email || undefined}>
              <span className="sr-only">{t('settings.email')}: </span>
              {loading ? t('common.loading') : email || '-'}
            </span>
            <button
              type="button"
              onClick={onLogout}
              className={`h-8 px-3 shrink-0 rounded-lg border border-white/[0.14] bg-transparent text-xs text-[#E5E7EB] hover:bg-white/[0.06] transition-colors ${focusRing}`}
            >
              {t('settings.logout')}
            </button>
          </div>
        </section>

        {/* Appearance */}
        <section>
          <h3 className={sectionLabel}>{t('settings.appearance')}</h3>
          <div className={group}>
            <label className="flex items-center gap-3 px-3.5 py-3 cursor-pointer">
              <span className="flex-1 min-w-0">
                <span className="block text-[13px] text-white">{t('settings.alwaysOnTop')}</span>
                <span className="block mt-0.5 text-xs text-[#9CA3AF]">{t('settings.alwaysOnTopDescription')}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={alwaysOnTop}
                onChange={handleAlwaysOnTopToggle}
                className={`w-[18px] h-[18px] shrink-0 accent-[#FF5100] cursor-pointer ${focusRing}`}
              />
            </label>
            {divider}
            <button
              type="button"
              onClick={() => setShowLanguageModal(true)}
              className={linkRow}
            >
              <span className="flex-1 min-w-0">
                <span className="block text-white">{t('settings.language')}</span>
                <span className="block mt-0.5 text-xs text-[#9CA3AF] truncate">{languageSummary}</span>
              </span>
              <span aria-hidden="true" className="text-[#9CA3AF]">›</span>
            </button>
            {window.electronDownloads && (
              <>
                {divider}
                {/* The folder as plain text (picked once, on the first download), with a way to open it. */}
                <div className="flex items-center gap-3 px-3.5 py-3 text-[13px]">
                  <span className="flex-1 min-w-0">
                    <span className="block text-white">{t('settings.downloadFolder')}</span>
                    <span className="block mt-0.5 text-xs text-[#9CA3AF] truncate" title={downloadFolder ?? undefined}>
                      {downloadFolder ?? t('settings.downloadFolderNone')}
                    </span>
                  </span>
                  {downloadFolder && (
                    <button
                      type="button"
                      onClick={() => window.electronDownloads?.showFolder().catch(() => undefined)}
                      className={`h-8 px-3 shrink-0 rounded-[8px] bg-white/[0.06] hover:bg-white/[0.10] text-[#D1D5DB] hover:text-white text-[12px] font-medium transition-colors ${focusRing}`}
                    >
                      {t('settings.showInFinder')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </section>

        {/* Read along pop-out */}
        {window.electronEpub && (
          <section>
            <h3 className={sectionLabel}>{t('settings.popout')}</h3>
            <div className={group}>
              <div className="flex items-center gap-3 px-3.5 py-3">
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] text-white">{t('settings.popoutTheme')}</span>
                  <span className="block mt-0.5 text-xs text-[#9CA3AF]">
                    {t(isStatic ? 'settings.popoutThemeStaticDescription' : 'settings.popoutThemeDynamicDescription')}
                  </span>
                </span>
                {segmented(
                  t('settings.popoutTheme'),
                  popoutTheme?.mode,
                  [
                    { value: 'dynamic', label: t('settings.popoutThemeDynamic') },
                    { value: 'static', label: t('settings.popoutThemeStatic') },
                  ],
                  (mode) => savePopoutTheme({ mode }),
                )}
              </div>
              {divider}
              <div className="flex items-center gap-3 px-3.5 py-3">
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] text-white">{t('settings.popoutDefaultTheme')}</span>
                  <span className="block mt-0.5 text-xs text-[#9CA3AF]">
                    {t(isStatic ? 'settings.popoutDefaultThemeStaticDescription' : 'settings.popoutDefaultThemeDynamicDescription')}
                  </span>
                </span>
                {segmented(
                  t('settings.popoutDefaultTheme'),
                  popoutTheme?.defaultTheme,
                  [
                    { value: 'light', label: t('settings.popoutThemeLight') },
                    { value: 'dark', label: t('settings.popoutThemeDark') },
                  ],
                  (defaultTheme) => savePopoutTheme({ defaultTheme }),
                )}
              </div>
            </div>
          </section>
        )}

        {/* Developer */}
        <section>
          <h3 className={sectionLabel}>{t('settings.developer', 'Developer')}</h3>
          <div className={group}>
            <button type="button" onClick={() => setShowLogsModal(true)} className={linkRow}>
              <span className="flex-1">{t('settings.viewLogs', 'View Session Logs')}</span>
              <span aria-hidden="true" className="text-[#9CA3AF]">›</span>
            </button>
          </div>
        </section>
      </div>
    </Modal>

    <LogsModal
      isOpen={showLogsModal}
      onClose={() => setShowLogsModal(false)}
    />

    <LanguageModal
      isOpen={showLanguageModal}
      onClose={() => setShowLanguageModal(false)}
    />
    </>
  );
}

export default SettingsModal;
