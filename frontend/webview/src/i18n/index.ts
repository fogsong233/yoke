import { useSyncExternalStore } from "react";
import { language, preference, subscribe } from "./runtime";

export { setLanguage, startLanguage, t, type MessageKey } from "./runtime";

export function useLanguagePreference() {
  return useSyncExternalStore(subscribe, preference, preference);
}

export function useLocale() {
  return useSyncExternalStore(subscribe, language, language);
}
