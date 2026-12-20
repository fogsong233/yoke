import { tmpdir } from "node:os";
import { AppServerClient, spawnAppServer, type Transport } from "./app-server";

export function taskProcess(cwd: string, source: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = { ...source, CODEX_HOME: cwd, CODEX_SQLITE_HOME: cwd };
  for (const key of [
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
  ])
    delete env[key];
  return { cwd, env, args: ["-c", 'cli_auth_credentials_store="ephemeral"'] };
}

type Login =
  | { type: "apiKey"; apiKey: string }
  | {
      type: "chatgptAuthTokens";
      accessToken: string;
      chatgptAccountId: string;
      chatgptPlanType: string | null;
    };

// Only the short-lived login client uses the device's Codex home. It never starts a thread.
export async function taskLogin(
  env: NodeJS.ProcessEnv,
  refresh = false,
  transport?: Transport,
): Promise<Login> {
  if (env.CODEX_API_KEY && !refresh) return { type: "apiKey", apiKey: env.CODEX_API_KEY };
  const client = new AppServerClient(transport ?? spawnAppServer({ cwd: tmpdir(), env }), {
    notification: () => {},
    request: () => Promise.reject(Error("Not available during login")),
    close: () => {},
  });
  const timer = setTimeout(() => client.close(), 15000);
  try {
    await client.initialize();
    const auth = await client.request<{ authMethod?: string; authToken?: string }>(
      "getAuthStatus",
      { includeToken: true, refreshToken: refresh },
    );
    if (auth.authToken && auth.authMethod === "apikey")
      return { type: "apiKey", apiKey: auth.authToken };
    if (
      auth.authToken &&
      (auth.authMethod === "chatgpt" || auth.authMethod === "chatgptAuthTokens")
    ) {
      const info = await client.request<{
        workspaceRouting?: { chatgptAccountId: string };
        account?: { planType?: string };
      }>("account/read", { refreshToken: false });
      const id = info.workspaceRouting?.chatgptAccountId;
      if (id)
        return {
          type: "chatgptAuthTokens",
          accessToken: auth.authToken,
          chatgptAccountId: id,
          chatgptPlanType: info.account?.planType ?? null,
        };
    }
    throw Error("Codex login required");
  } catch {
    throw Error(
      "Cannot use this device's Codex login. Sign in to Codex or configure an OpenAI API key on that device.",
    );
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

export async function loginTask(client: AppServerClient, cwd: string, login: () => Promise<Login>) {
  const { config } = await client.request<{
    config: {
      mcp_servers?: Record<string, unknown>;
      model_provider?: string;
      cli_auth_credentials_store?: string;
    };
  }>("config/read", { cwd });
  if (
    !config ||
    Object.keys(config.mcp_servers ?? {}).length ||
    config.cli_auth_credentials_store !== "ephemeral" ||
    (config.model_provider && config.model_provider !== "openai")
  )
    throw Error("Codex requires an isolated configuration for temporary conversations.");
  const credentials = await login();
  try {
    const result = await client.request<{ type: string }>("account/login/start", credentials);
    if (result.type !== credentials.type) throw Error("Unexpected login type");
  } catch {
    throw Error("Codex could not start a private conversation with this device's login.");
  }
}
