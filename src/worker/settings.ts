import path from "node:path";
import { parseEnv } from "node:util";

const names = ["SONAR_TOKEN", "DISCORD_WEBHOOK_URL", "PIPER_VOICE_DIR", "PIPER_BIN_DIR"];

/** Puts the folder holding piper and ffmpeg first on PATH, so no terminal has to be prepared. */
function addToPath(env: Record<string, string | undefined>, folder: string): void {
  // Windows spells it "Path", and a plain object, unlike process.env, tells the two apart.
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  env[key] = [folder, env[key]].filter(Boolean).join(path.delimiter);
}

/**
 * The text of .env is the only source of these settings: a value left in a terminal or saved
 * for the user is dropped, so what is in the file is what a run uses.
 */
export function applySettings(text: string, env: Record<string, string | undefined> = process.env): void {
  const values = parseEnv(text.replace(/^\uFEFF/, ""));
  for (const name of names) {
    Reflect.deleteProperty(env, name);
    if (values[name]) env[name] = values[name];
  }
  if (env.PIPER_BIN_DIR) addToPath(env, env.PIPER_BIN_DIR);
}
