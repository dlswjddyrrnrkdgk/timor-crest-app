import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { LANGUAGE_STORAGE_KEY, normalizeLanguage, translations } from "./translations.js";

const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const [language, setLanguage] = useState(() => {
    if (typeof window === "undefined") return "en";
    return normalizeLanguage(window.localStorage.getItem(LANGUAGE_STORAGE_KEY));
  });

  useEffect(() => {
    document.documentElement.lang = language === "en" ? "en" : "ko";
  }, [language]);

  function changeLanguage(nextLanguage) {
    const normalizedLanguage = normalizeLanguage(nextLanguage);
    setLanguage(normalizedLanguage);
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, normalizedLanguage);
  }

  function toggleLanguage() {
    changeLanguage(language === "en" ? "kr" : "en");
  }

  function t(key, replacements = {}) {
    const dictionary = language === "en" ? translations.en : translations.kr;
    let translated = dictionary[key];
    if (!translated && typeof key === "string") {
      // "<known message>: <server detail>" -> translate the known part, keep the detail as it came
      const cut = key.indexOf(": ");
      if (cut > 0 && dictionary[key.slice(0, cut)]) translated = dictionary[key.slice(0, cut)] + key.slice(cut);
    }
    translated = translated || key;
    return Object.entries(replacements).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, value ?? ""),
      translated,
    );
  }

  const value = useMemo(() => ({ changeLanguage, language, t, toggleLanguage }), [language]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("useLanguage must be used inside LanguageProvider");
  return context;
}
