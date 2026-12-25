import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { t as translate, type LangCode, type TranslationKey } from './translations';

const LANG_STORAGE_KEY = 'fnv.i18n.lang';

export interface LanguageContextValue {
  lang: LangCode;
  setLang(lang: LangCode): void;
  toggle(): void;
  t(key: TranslationKey): string;
}

const LanguageContext = createContext<LanguageContextValue | undefined>(undefined);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<LangCode>('en');

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(LANG_STORAGE_KEY)
      .then((stored) => {
        if (!cancelled && (stored === 'en' || stored === 'hi')) {
          setLangState(stored);
        }
      })
      .catch(() => {
        // Keep the default language if storage is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setLang = useCallback((next: LangCode) => {
    setLangState(next);
    AsyncStorage.setItem(LANG_STORAGE_KEY, next).catch(() => {});
  }, []);

  const toggle = useCallback(() => {
    setLangState((current) => {
      const next: LangCode = current === 'en' ? 'hi' : 'en';
      AsyncStorage.setItem(LANG_STORAGE_KEY, next).catch(() => {});
      return next;
    });
  }, []);

  const value = useMemo<LanguageContextValue>(
    () => ({
      lang,
      setLang,
      toggle,
      t: (key: TranslationKey) => translate(key, lang),
    }),
    [lang, setLang, toggle],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return ctx;
}
