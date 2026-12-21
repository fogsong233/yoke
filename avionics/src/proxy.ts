import type { DriverId } from "./types";

export interface ProxySpec {
  readonly url: string;
  readonly noProxy?: readonly string[];
}

export type ProxySetting = ProxySpec | false;

export interface ProxyOptions {
  readonly proxy?: ProxySetting;
  readonly harnessProxies?: Readonly<Partial<Record<DriverId, ProxySetting>>>;
}

const BYPASS = ["localhost", "127.0.0.1", "::1", "[::1]"];

export function proxyEnv(
  setting: ProxySetting | undefined,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const noProxy = [
    ...new Set([
      ...BYPASS,
      ...(setting
        ? (setting.noProxy ?? [])
        : (env.no_proxy ?? env.NO_PROXY ?? "").split(",").filter(Boolean)),
    ]),
  ].join(",");
  if (setting === undefined) return { ...env, NO_PROXY: noProxy, no_proxy: noProxy };
  const result = Object.fromEntries(
    Object.entries(env).filter(([key]) => !/^(?:https?|all|no)_proxy$/i.test(key)),
  );
  if (setting === false) return result;
  const proxy = new URL(setting.url);
  if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
    throw new Error("Expected an HTTP or HTTPS proxy URL");
  }
  return {
    ...result,
    HTTP_PROXY: proxy.href,
    HTTPS_PROXY: proxy.href,
    http_proxy: proxy.href,
    https_proxy: proxy.href,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}

export function selectProxy(settings: ProxyOptions, driver: DriverId): ProxySetting | undefined {
  return (
    (settings.harnessProxies && Object.hasOwn(settings.harnessProxies, driver)
      ? settings.harnessProxies[driver]
      : undefined) ?? settings.proxy
  );
}
