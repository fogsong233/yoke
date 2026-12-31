import { effectiveAccount, type DeviceConfig } from "./config";
import { backendForModel } from "./presets";
import type { Backend } from "./models";
export function providerNameForModel(providers: DeviceConfig["providers"], model: string) {
  return Object.keys(providers).find((name) => model.startsWith(name));
}
export function sessionEnvironment(
  config: Pick<DeviceConfig, "accounts" | "cursor" | "providers">,
  defaultAccount: string | null,
  model: string,
  account?: string,
  backend: Backend = backendForModel(model),
): Record<string, string> | undefined {
  if (backend === "agy" || backend === "qoder" || backend === "acp") return undefined;
  if (backend === "cursor") {
    const key = config.cursor?.api_key;
    return key ? { CURSOR_API_KEY: key } : undefined;
  }
  const resolved = effectiveAccount(account, defaultAccount, config.accounts);
  const provider = resolveProviderEnv(model);
  const token = resolved ? config.accounts[resolved]?.oauth_token : undefined;
  const acct = token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : undefined;
  if (!provider && !acct) return undefined;
  return { ...provider, ...acct };

  function resolveProviderEnv(model: string): Record<string, string> | undefined {
    const name = providerNameForModel(config.providers, model);
    if (name === undefined) return;
    const cfg = config.providers[name];
    return {
      ANTHROPIC_BASE_URL: cfg.base_url,
      ANTHROPIC_AUTH_TOKEN: cfg.api_key,
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    };
  }
}
