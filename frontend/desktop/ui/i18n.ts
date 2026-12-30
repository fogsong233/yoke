import { readLanguage, resolveLanguage, translator } from "../../../wire/src/ui-language";
import { en, zhCN } from "./messages";

type MessageKey = keyof typeof en;
const key = "yoke.language";
let current = readLanguage(null);
export function preference() {
  try {
    return readLanguage(window.localStorage?.getItem(key) ?? current);
  } catch {
    return current;
  }
}
export function chooseLanguage(value: string) {
  current = readLanguage(value);
  try {
    window.localStorage?.setItem(key, current);
  } catch {
    // An unavailable preference store must not block setup.
  }
}
export function locale() {
  return resolveLanguage(preference(), navigator.language);
}
export const t = translator(en, zhCN, locale);

type SimpleKey = {
  [K in MessageKey]: (typeof en)[K] extends `${string}{${string}}${string}` ? never : K;
}[MessageKey];

function staticKey(value: unknown): value is SimpleKey {
  return (
    typeof value === "string" && Object.hasOwn(en, value) && !en[value as MessageKey].includes("{")
  );
}

export function errorText(value: unknown) {
  return t(staticKey(value) ? value : "operationFailed");
}

export function translatePage(root: Document) {
  root.documentElement.lang = locale();
  for (const element of root.querySelectorAll<HTMLElement>("[data-text], [data-placeholder]")) {
    const { text, placeholder } = element.dataset;
    if (staticKey(text)) element.textContent = t(text);
    if (staticKey(placeholder)) element.setAttribute("placeholder", t(placeholder));
  }
}
