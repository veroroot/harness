import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const source = new URL("..", import.meta.url);

function sh(cwd, command, args, env = {}) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function harness(cwd, ...args) {
  return sh(cwd, process.execPath, [join(cwd, "harness", "cli.mjs"), ...args], { HARNESS_ROOT: cwd, GITLAB_CI: "", GITHUB_ACTIONS: "" });
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "harness-lite-"));
  const repo = join(root, "repo");
  sh(root, "git", ["init", "--bare", "-b", "main", "remote.git"]);
  sh(root, "git", ["init", "-b", "main", "repo"]);
  cpSync(new URL("harness", source), join(repo, "harness"), { recursive: true });
  const config = JSON.parse(readFileSync(new URL("harness.config.json", source), "utf8"));
  config.checks = [{ name: "ok", command: ["node", "-e", "process.exit(0)"], scope: ["local", "ci"], timeoutMs: 10000 }];
  writeFileSync(join(repo, "harness.config.json"), JSON.stringify(config, null, 2));
  writeFileSync(join(repo, ".gitignore"), ".harness/\n");
  for (const args of [["config", "user.email", "t@example.com"], ["config", "user.name", "t"], ["add", "."], ["commit", "-m", "init"], ["remote", "add", "origin", join(root, "remote.git")], ["push", "origin", "main"]]) {
    sh(repo, "git", args);
  }
  return { root, repo };
}

test("new → start → check → review, then CI policy agrees with local policy", () => {
  const { root, repo } = setup();
  try {
    assert.equal(harness(repo, "new", "--id", "add-sum", "--title", "합계 함수", "--paths", "src/**,tests/**").code, 0);
    assert.equal(harness(repo, "start", "--task", "add-sum").code, 0);

    writeFileSync(join(repo, "harness.config.json.bak"), "x");
    let result = harness(repo, "check");
    assert.equal(result.code, 1);
    assert.match(result.out, /작업 범위\(allowedPaths\) 밖/);
    rmSync(join(repo, "harness.config.json.bak"));

    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "sum.mjs"), "export const sum = (a, b) => a + b;\n");
    result = harness(repo, "check");
    assert.match(result.out, /테스트 변경/);

    mkdirSync(join(repo, "tests"));
    writeFileSync(join(repo, "tests", "sum.test.mjs"), "import test from 'node:test';\ntest('sum', () => {});\n");
    result = harness(repo, "review");
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /REVIEW READY/);
    assert.match(harness(repo, "review").out, /SKIP local checks/);

    sh(repo, "git", ["add", "--all"]);
    sh(repo, "git", ["commit", "-m", "feat: sum"]);
    result = harness(repo, "ci", "--base", "origin/main", "--branch", "agent/add-sum");
    assert.equal(result.code, 0, result.out);

    writeFileSync(join(repo, "src", "leak.mjs"), `export const token = "${"glpat-"}abcdefghijklmnopqrstu";\n`);
    sh(repo, "git", ["add", "--all"]);
    sh(repo, "git", ["commit", "-m", "leak"]);
    result = harness(repo, "ci", "--base", "origin/main", "--branch", "agent/add-sum");
    assert.equal(result.code, 1);
    assert.match(result.out, /비밀정보 의심 GitLab 토큰: src\/leak.mjs:1/);
    assert.ok(!result.out.includes("abcdefghij"));

    result = harness(repo, "ci", "--base", "origin/main", "--branch", "feature/manual");
    assert.match(result.out, /작업 브랜치가 아닙니다/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("protected task cannot start until a human approves it", () => {
  const { root, repo } = setup();
  try {
    harness(repo, "new", "--id", "tune-ci", "--title", "CI 조정", "--mode", "protected", "--paths", ".gitlab-ci.yml");
    const result = harness(repo, "start", "--task", "tune-ci");
    assert.equal(result.code, 1);
    assert.match(result.out, /approved/);
    assert.match(result.out, /declaredBy/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
