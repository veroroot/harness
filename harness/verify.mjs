import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, untrackedFiles } from "./git.mjs";

const FAILURE_TAIL_LINES = 40;

function quoteForCmd(arg) {
  return /^[\w./:=@+-]+$/.test(arg) ? arg : `"${String(arg).replaceAll('"', '""')}"`;
}

/** Windows needs a shell for npm/npx (.cmd shims); everything else runs without a shell. */
function spawnCheck(command, cwd, env) {
  const [executable, ...args] = command;
  const resolved = executable === "node" ? process.execPath : executable;
  if (process.platform === "win32" && resolved !== process.execPath) {
    return spawn([resolved, ...args].map(quoteForCmd).join(" "), { cwd, env, shell: true });
  }
  return spawn(resolved, args, { cwd, env, shell: false });
}

function runOne(check, { cwd, logDir }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const env = { ...process.env, PYTHONIOENCODING: process.env.PYTHONIOENCODING || "utf-8" };
    let output = "";
    let timedOut = false;
    let child;
    try {
      child = spawnCheck(check.command, cwd, env);
    } catch (error) {
      resolve({ name: check.name, passed: false, durationMs: 0, error: error.message, output: "" });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, check.timeoutMs);
    child.stdout?.on("data", (chunk) => { output += chunk; });
    child.stderr?.on("data", (chunk) => { output += chunk; });
    const finish = (code, error) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      const logFile = logDir ? join(logDir, `${check.name}.log`) : null;
      if (logFile) writeFileSync(logFile, output, "utf8");
      resolve({
        name: check.name,
        passed: !timedOut && !error && code === 0,
        durationMs,
        exitCode: code,
        error: timedOut ? `제한 시간 ${check.timeoutMs}ms 초과` : error?.message ?? null,
        logFile,
        output,
      });
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code, null));
  });
}

/**
 * Runs the checks for one scope. Checks run concurrently up to `concurrency` unless a check sets
 * `"parallel": false`, which runs alone after the parallel batch.
 */
export async function runChecks(checks, { scope, cwd, logDir, concurrency = 2, print = console.log } = {}) {
  const selected = checks.filter((check) => check.scope.includes(scope));
  if (logDir) mkdirSync(logDir, { recursive: true });
  const parallel = selected.filter((check) => check.parallel !== false);
  const serial = selected.filter((check) => check.parallel === false);
  const results = new Array(selected.length);
  let next = 0;
  const worker = async () => {
    while (next < parallel.length) {
      const check = parallel[next];
      next += 1;
      results[selected.indexOf(check)] = await runOne(check, { cwd, logDir });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, parallel.length)) }, worker));
  for (const check of serial) results[selected.indexOf(check)] = await runOne(check, { cwd, logDir });

  for (const result of results) {
    print(`${result.passed ? "PASS" : "FAIL"} ${result.name} (${(result.durationMs / 1000).toFixed(1)}s)${result.error ? ` - ${result.error}` : ""}`);
    if (!result.passed) {
      const tail = result.output.trimEnd().split(/\r?\n/).slice(-FAILURE_TAIL_LINES).join("\n");
      if (tail) print(tail);
      if (result.logFile) print(`  전체 로그: ${result.logFile}`);
    }
  }
  const passed = results.every((result) => result.passed);
  return { scope, passed, results: results.map(({ output, ...rest }) => rest) };
}

/** Identifies the exact tree that was verified, so finish can skip re-running unchanged checks. */
export function treeFingerprint(base, cwd, checks) {
  const hash = createHash("sha256");
  hash.update(git(["rev-parse", "HEAD"], cwd));
  hash.update(git(["diff", "--binary", base], cwd));
  for (const file of untrackedFiles(cwd).sort()) {
    hash.update(`\0${file}\0`);
    hash.update(readFileSync(join(cwd, file)));
  }
  hash.update(JSON.stringify(checks));
  return hash.digest("hex");
}
