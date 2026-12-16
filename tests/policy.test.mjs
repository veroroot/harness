import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  evaluateChanges, globToRegExp, matchesAny, packageDependenciesDiffer, parseTask, scanDiffForSecrets,
  validateConfig, validateTask,
} from "../harness/policy.mjs";

const config = validateConfig(JSON.parse(readFileSync(new URL("../harness.config.json", import.meta.url), "utf8")));
const feature = { id: "fix-label", title: "라벨 수정", status: "approved", mode: "feature", allowedPaths: ["src/**", "tests/**"], approvals: [] };

test("glob: * stays in a segment, ** spans segments, **/ also matches the root", () => {
  assert.ok(globToRegExp("src/*.js").test("src/a.js"));
  assert.ok(!globToRegExp("src/*.js").test("src/a/b.js"));
  assert.ok(globToRegExp("src/**").test("src/a/b.js"));
  assert.ok(matchesAny("a.test.mjs", ["**/*.test.*"]));
  assert.ok(matchesAny("deep/x/a.test.mjs", ["**/*.test.*"]));
  assert.ok(!matchesAny("srcx/a.js", ["src/**"]));
});

test("in-scope feature change with a test passes", () => {
  const result = evaluateChanges({ changes: [{ path: "src/a.js", status: "M" }, { path: "tests/a.test.mjs", status: "M" }], task: feature, config });
  assert.deepEqual(result.errors, []);
});

test("out-of-scope, protected, and dependency changes fail", () => {
  const result = evaluateChanges({
    changes: [{ path: "docs/x.md", status: "A" }, { path: "harness/cli.mjs", status: "M" }, { path: "package-lock.json", status: "M" }],
    task: { ...feature, allowedPaths: ["**"] },
    config,
  });
  assert.match(result.errors.join("\n"), /보호 경로/);
  assert.match(result.errors.join("\n"), /dependency/);
  const scoped = evaluateChanges({ changes: [{ path: "docs/x.md", status: "A" }], task: feature, config });
  assert.match(scoped.errors[0], /작업 범위\(allowedPaths\) 밖/);
});

test("task MD itself is always in scope", () => {
  const result = evaluateChanges({ changes: [{ path: "tasks/fix-label.md", status: "A" }], task: feature, config });
  assert.deepEqual(result.errors, []);
});

test("source change without tests fails unless a reason is given; deleted tests warn", () => {
  const changes = [{ path: "src/a.js", status: "M" }];
  assert.match(evaluateChanges({ changes, task: feature, config }).errors.join(), /테스트 변경/);
  assert.deepEqual(evaluateChanges({ changes, task: { ...feature, testsNotNeeded: "주석만 수정" }, config }).errors, []);
  const warnOnly = { ...config, policy: { ...config.policy, testChange: "warn" } };
  assert.equal(evaluateChanges({ changes, task: feature, config: warnOnly }).warnings.length, 1);
  const deleted = evaluateChanges({ changes: [...changes, { path: "tests/a.test.mjs", status: "D" }], task: { ...feature, testsNotNeeded: "x" }, config });
  assert.match(deleted.warnings.join(), /삭제된 테스트/);
});

test("package.json script edits are not dependency changes", () => {
  assert.equal(packageDependenciesDiffer('{"scripts":{"a":"1"}}', '{"scripts":{"a":"2"}}'), false);
  assert.equal(packageDependenciesDiffer('{"dependencies":{}}', '{"dependencies":{"x":"1"}}'), true);
});

test("protected task needs a human declaration and protected-path approval", () => {
  const problems = validateTask({ ...feature, mode: "protected" }, config);
  assert.ok(problems.some((item) => item.includes("protected-path")));
  assert.ok(problems.some((item) => item.includes("declaredBy")));
  assert.deepEqual(validateTask({ ...feature, mode: "protected", approvals: ["protected-path"], declaredBy: "홍길동" }, config), []);
  assert.ok(validateTask({ ...feature, status: "draft" }, config).some((item) => item.includes("approved")));
  assert.ok(validateTask({ ...feature, allowedPaths: ["../x/**"] }, config).some((item) => item.includes("상대 경로")));
});

test("secret scan reports kind and line of added lines only, honoring the allow marker", () => {
  const diff = [
    "diff --git a/src/a.js b/src/a.js",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1,0 +10,3 @@",
    `+const token = "${"glpat-"}abcdefghijklmnopqrstu";`,
    "+const ok = 1;",
    `+const fake = "${"ghp_"}${"a".repeat(36)}"; // harness-secret-scan: allow`,
    "-const removed = \"glpat-zzzzzzzzzzzzzzzzzzzzzz\";",
  ].join("\n");
  const findings = scanDiffForSecrets(diff, config.policy.secretAllowMarker);
  assert.ok(findings.length > 0);
  assert.ok(findings.every((finding) => finding.file === "src/a.js" && finding.line === 10));
  assert.ok(findings.some((finding) => finding.kind === "GitLab 토큰"));
  assert.ok(!JSON.stringify(findings).includes("abcdefghij"));
});

test("config rejects plaintext forge URLs and attempts to disable invariants", () => {
  assert.throws(() => validateConfig({ ...config, forge: { ...config.forge, url: "http://gitlab.local" } }), /https/);
  assert.throws(() => validateConfig({ ...config, policy: { ...config.policy, secretScan: false } }), /안전 불변식/);
  assert.throws(() => validateConfig({ ...config, checks: [{ name: "x", command: ["node"], scope: ["dev"], timeoutMs: 5000 }] }), /scope/);
});

test("task front matter is JSON", () => {
  assert.equal(parseTask('---\n{"id":"a"}\n---\n# a').id, "a");
  assert.throws(() => parseTask("# no front matter"), /front matter/);
});
