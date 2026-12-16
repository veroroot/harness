import assert from "node:assert/strict";
import test from "node:test";
import { runChecks } from "../harness/verify.mjs";

const sleep = (ms, code = 0) => ["node", "-e", `setTimeout(() => process.exit(${code}), ${ms})`];

test("runs only the requested scope, in parallel, and records durations", async () => {
  const checks = [
    { name: "a", command: sleep(400), scope: ["local", "ci"], timeoutMs: 10_000 },
    { name: "b", command: sleep(400), scope: ["local"], timeoutMs: 10_000 },
    { name: "ci-only", command: sleep(10, 1), scope: ["ci"], timeoutMs: 10_000 },
  ];
  const started = Date.now();
  const outcome = await runChecks(checks, { scope: "local", cwd: process.cwd(), concurrency: 2, print: () => {} });
  assert.equal(outcome.passed, true);
  assert.deepEqual(outcome.results.map((result) => result.name), ["a", "b"]);
  assert.ok(outcome.results.every((result) => result.durationMs > 0));
  assert.ok(Date.now() - started < 780, "두 검사가 병렬로 실행돼야 합니다");
});

test("a failure or timeout fails the scope and prints the log tail", async () => {
  const printed = [];
  const outcome = await runChecks([
    { name: "fails", command: ["node", "-e", "console.error('boom'); process.exit(3)"], scope: ["ci"], timeoutMs: 10_000 },
    { name: "slow", command: sleep(5_000), scope: ["ci"], timeoutMs: 1_000, parallel: false },
  ], { scope: "ci", cwd: process.cwd(), print: (line) => printed.push(line) });
  assert.equal(outcome.passed, false);
  assert.equal(outcome.results[0].exitCode, 3);
  assert.match(outcome.results[1].error, /제한 시간/);
  assert.ok(printed.some((line) => line.includes("boom")));
});
