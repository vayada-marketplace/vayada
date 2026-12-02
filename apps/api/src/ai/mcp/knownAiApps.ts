/**
 * The AI apps that may connect to vayada's MCP server (plan 3.8; Flamur 2026-11-17 "yes know apps
 * only", 2026-11-18: vayada checks a new app once and adds it here for every hotel). The keys are
 * the apps' Client ID Metadata Document URLs, which WorkOS puts in the token's `client_id`
 * (seen on staging, research 09 T3). Any other app gets no access.
 */
export const KNOWN_AI_APPS: Readonly<Record<string, string>> = Object.freeze({
  "https://claude.ai/oauth/mcp-oauth-client-metadata": "Claude",
  "https://claude.ai/oauth/claude-code-client-metadata": "Claude Code",
  "https://chatgpt.com/oauth/client.json": "ChatGPT",
  "https://chatgpt.com/oauth/codex/client.json": "Codex",
});

export function isKnownAiApp(clientId: string): boolean {
  return Object.hasOwn(KNOWN_AI_APPS, clientId);
}
