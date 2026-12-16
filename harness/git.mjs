import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function runGit(args, cwd, { input, timeout = 120_000 } = {}) {
  return spawnSync("git", args, {
    cwd,
    input,
    timeout,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

export function git(args, cwd, options) {
  const result = runGit(args, cwd, options);
  if (result.error || result.status !== 0) {
    const detail = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim() || result.error?.message || "";
    throw new Error(`git ${args[0]} 실패${detail ? `:\n${detail}` : ""}`);
  }
  return result.stdout.trim();
}

export function gitOk(args, cwd) {
  const result = runGit(args, cwd);
  return !result.error && result.status === 0;
}

export function currentBranch(cwd) {
  return git(["branch", "--show-current"], cwd);
}

export function mergeBase(a, b, cwd) {
  return git(["merge-base", a, b], cwd);
}

function parseNameStatus(text) {
  const parts = text.split("\0").filter(Boolean);
  const changes = [];
  for (let index = 0; index < parts.length; index += 1) {
    const status = parts[index][0];
    if (status === "R" || status === "C") {
      changes.push({ status: "D", path: parts[index + 1] }, { status: "A", path: parts[index + 2] });
      index += 2;
    } else {
      changes.push({ status, path: parts[index + 1] });
      index += 1;
    }
  }
  return changes;
}

/** Working tree (local) changes against base, including untracked files. */
export function workingTreeChanges(base, cwd) {
  const tracked = parseNameStatus(git(["diff", "--name-status", "-z", "-M", base], cwd));
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], cwd)
    .split("\0").filter(Boolean).map((path) => ({ status: "A", path }));
  return [...tracked, ...untracked];
}

/** Committed changes base..head (CI). */
export function committedChanges(base, head, cwd) {
  return parseNameStatus(git(["diff", "--name-status", "-z", "-M", base, head], cwd));
}

export function addedLinesDiff(base, head, cwd) {
  const args = ["diff", "--unified=0", "--no-color", "--no-ext-diff", base];
  if (head) args.push(head);
  return git(args, cwd);
}

export function untrackedFiles(cwd) {
  return git(["ls-files", "--others", "--exclude-standard", "-z"], cwd).split("\0").filter(Boolean);
}

export function readAt(ref, path, cwd) {
  const result = runGit(["show", `${ref}:${path}`], cwd);
  return result.status === 0 ? result.stdout : null;
}

export function readWorking(path, cwd) {
  try {
    return readFileSync(join(cwd, path), "utf8");
  } catch {
    return null;
  }
}

export function remoteUrl(remote, cwd) {
  const result = runGit(["remote", "get-url", remote], cwd);
  return result.status === 0 ? result.stdout.trim() : null;
}
