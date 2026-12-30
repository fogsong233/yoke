export type Language = "en" | "zh-CN";
export type LanguagePreference = "system" | Language;

export const languagePreferences = ["system", "en", "zh-CN"] as const;

export function readLanguage(value: string | null): LanguagePreference {
  return languagePreferences.find((language) => language === value) ?? "system";
}

export function resolveLanguage(preference: LanguagePreference, system = ""): Language {
  if (preference !== "system") return preference;
  return system.split("-")[0]?.toLowerCase() === "zh" ? "zh-CN" : "en";
}

type Placeholders<S extends string> = S extends `${string}{${infer Key}}${infer Rest}`
  ? Key | Placeholders<Rest>
  : never;
type Arguments<S extends string> = [Placeholders<S>] extends [never]
  ? []
  : [values: Record<Placeholders<S>, string | number>];

export function translator<const M extends Record<string, string>>(
  english: M,
  chinese: { [K in keyof M]: string },
  language: () => Language,
) {
  return <K extends keyof M>(key: K, ...args: Arguments<M[K]>): string => {
    const message = (language() === "zh-CN" ? chinese : english)[key];
    const values: Record<string, string | number> | undefined = args[0];
    if (!values) return message;
    return message.replace(/\{(\w+)\}/g, (_, name: string) => {
      if (!Object.hasOwn(values, name)) throw Error(`Missing message parameter ${name}`);
      return String(values[name]);
    });
  };
}
