import { tmpdir } from "node:os";
import { AppServerClient, spawnAppServer, type Transport } from "./app-server";
import { z } from "zod";

export const taskProfile = "agent_team_conversation";

export function taskProcess(cwd: string, source: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      /^(PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_ALL|TZ|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|CODEX_CA_CERTIFICATE|OPENAI_BASE_URL)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  Object.assign(env, { HOME: cwd, USERPROFILE: cwd, CODEX_HOME: cwd, CODEX_SQLITE_HOME: cwd });
  const args = [
    'cli_auth_credentials_store="ephemeral"',
    'approval_policy="never"',
    `permissions={${taskProfile}={filesystem={":root"="deny"},network={enabled=false}}}`,
    `default_permissions="${taskProfile}"`,
    "project_doc_max_bytes=0",
    'web_search="disabled"',
    "agents.max_depth=0",
    "agents.max_threads=1",
    "features.skip_host_skill_discovery=true",
    "suppress_unstable_features_warning=true",
    ...[
      "shell_tool",
      "unified_exec",
      "shell_snapshot",
      "view_image",
      "hooks",
      "plugins",
      "remote_plugin",
      "apps",
      "image_generation",
      "memories",
      "goals",
      "skill_mcp_dependency_install",
      "multi_agent",
      "multi_agent_v2",
    ].map((name) => "features." + name + "=false"),
  ].flatMap((value) => ["-c", value]);
  return { cwd, env, args };
}

const threadPolicy = z.object({
  approvalPolicy: z.literal("never"),
  activePermissionProfile: z.object({ id: z.literal(taskProfile), extends: z.null() }),
  sandbox: z.object({ type: z.literal("readOnly"), networkAccess: z.literal(false) }),
});

export function checkTaskPolicy(response: unknown) {
  if (!threadPolicy.safeParse(response).success)
    throw Error(
      "Codex did not confirm the restricted conversation permissions. Update Codex on this device.",
    );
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
