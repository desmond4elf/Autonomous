import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import fa from './locales/fa.json';
import { useSettings, type Language } from './store/settingsStore';

export function applyDocumentLanguage(language: Language): void {
  const root = document.documentElement;
  root.lang = language;
  root.dir = language === 'fa' ? 'rtl' : 'ltr';
}

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    fa: { translation: fa },
  },
  lng: useSettings.getState().language === 'fa' ? 'fa' : 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false,
});

applyDocumentLanguage(useSettings.getState().language);
// Keep the main process copy in sync (used by dialogs and the splash on next launch).
void window.electronAPI?.setLanguage?.(useSettings.getState().language);

useSettings.subscribe((state, prev) => {
  if (state.language === prev.language) return;
  void i18n.changeLanguage(state.language);
  applyDocumentLanguage(state.language);
  void window.electronAPI?.setLanguage?.(state.language);
});

export default i18n;
