import {
  readLanguage,
  resolveLanguage,
  translator,
  type LanguagePreference,
} from "yoke-wire/ui-language";
import { readSetting, writeSetting } from "../core/settings";
import { en, zhCN } from "./messages";

const key = "yoke.language";
const listeners = new Set<() => void>();
let current = readLanguage(null);
export const preference = () => readLanguage(readSetting(key) ?? current);
export const language = () => resolveLanguage(preference(), navigator.language);
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const refresh = () => {
  document.documentElement.lang = language();
  listeners.forEach((listener) => listener());
};

export function startLanguage() {
  refresh();
  window.addEventListener("languagechange", refresh);
  const sync = (event: StorageEvent) => {
    if (event.key === key || event.key === null) refresh();
  };
  window.addEventListener("storage", sync);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener("languagechange", refresh);
  };
}

export function setLanguage(value: LanguagePreference) {
  current = value;
  writeSetting(key, value);
  refresh();
}

export const t = translator(en, zhCN, language);
export type MessageKey = keyof typeof en;
