import { runCommand, type CommandRunner } from "./process.js";

const names = ["SONAR_TOKEN", "DISCORD_WEBHOOK_URL", "PIPER_VOICE_DIR"];

async function savedValue(run: CommandRunner, name: string): Promise<string | undefined> {
  const result = await run({ executable: "reg", args: ["query", String.raw`HKCU\Environment`, "/v", name], cwd: process.cwd(), timeoutMs: 10_000 });
  if (result.status !== "ok") return undefined;
  return new RegExp(String.raw`${name}\s+REG_(?:EXPAND_)?SZ\s+(\S.*)`).exec(result.stdout)?.[1]?.trim();
}

/**
 * Windows keeps user variables in the registry, and a terminal opened before one was saved never
 * sees it. Missing ones are read from there, so a run does not silently skip Discord.
 */
export async function loadUserVariables(
  run: CommandRunner = runCommand,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (platform !== "win32") return;
  for (const name of names) {
    if (env[name]) continue;
    const value = await savedValue(run, name);
    if (value) env[name] = value;
  }
}
