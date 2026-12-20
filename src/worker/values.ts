import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export const maxChangeLength = 200;

const issueKeyPattern = /^[A-Za-z0-9_-]{1,100}$/;
const ruleIdPattern = /^[A-Za-z0-9_.-]{1,60}:[A-Za-z0-9_.-]{1,100}$/;
const branchPrefix = "night-shift/";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isIssueKey(value: string): boolean {
  return issueKeyPattern.test(value);
}

export function isRuleId(value: string): boolean {
  return ruleIdPattern.test(value);
}

/** Returns null when the issue key is not safe to use in a branch name. */
export function branchForIssue(issueKey: string): string | null {
  return isIssueKey(issueKey) ? branchPrefix + issueKey : null;
}

export function isIssueBranch(branch: string): boolean {
  return branch.startsWith(branchPrefix) && isIssueKey(branch.slice(branchPrefix.length));
}

function replaceControlCharacters(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
}

/** Collapses untrusted text to one printable line of limited length. */
export function oneLine(text: string, maxLength: number = maxChangeLength): string {
  const line = replaceControlCharacters(text).split(" ").filter((word) => word !== "").join(" ");
  return line.length <= maxLength ? line : line.slice(0, maxLength - 3) + "...";
}

/** Shortens a path from the left, so the file name stays visible. */
export function shortPath(filePath: string): string {
  const maxLength = 90;
  return filePath.length <= maxLength ? filePath : "..." + filePath.slice(3 - maxLength);
}

/** Returns a forward-slash path inside the repository, or null when it is unsafe. */
export function normalizeRepoPath(filePath: string): string | null {
  const unified = filePath.replaceAll("\\", "/");
  if (unified === "" || /[\p{Cc}:]/u.test(unified)) return null;
  const isUnsafe = unified
    .split("/")
    .some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git");
  return isUnsafe ? null : unified;
}

/** True only for a regular file whose real location is inside the repository. */
export async function isRegularFileInside(repoDir: string, filePath: string): Promise<boolean> {
  try {
    const root = await realpath(repoDir);
    const expected = path.join(root, filePath);
    const info = await lstat(expected);
    if (!info.isFile()) return false;
    const relative = path.relative(root, await realpath(expected));
    return relative.replaceAll("\\", "/").toLowerCase() === filePath.toLowerCase();
  } catch {
    return false;
  }
}
