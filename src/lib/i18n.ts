import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import en from '../locales/en/index';
import ar from '../locales/ar/index';

const params = new URLSearchParams(window.location.search);
const checkout = new URLSearchParams(sessionStorage.getItem('watheq:checkoutReturn') || '');
const requested = params.get('lang') ?? (window.location.pathname === '/' ? checkout.get('lang') : null);

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      ar: { translation: ar },
    },
    lng: requested === 'ar' || requested === 'en' ? requested : undefined,
    fallbackLng: 'en',
    supportedLngs: ['en', 'ar'],
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
    },
  });

export default i18n;
