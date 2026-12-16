import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { apiBaseFor, assertSecureTransport, detectProvider, ensureChangeRequestViaApi, gitlabPushOptions, parseRemote, publish } from "../harness/forge.mjs";
import { ciContext } from "../harness/cli.mjs";

const config = JSON.parse(readFileSync(new URL("../harness.config.json", import.meta.url), "utf8"));

test("remotes: https and ssh parse; embedded credentials are rejected", () => {
  assert.deepEqual(parseRemote("https://github.com/acme/app.git"), { protocol: "https", host: "github.com", path: "acme/app" });
  assert.deepEqual(parseRemote("git@gitlab.example.com:team/app.git"), { protocol: "ssh", host: "gitlab.example.com", path: "team/app" });
  assert.throws(() => parseRemote("https://user:secret@github.com/acme/app.git"), /인증정보/);
});

test("provider auto-detection and explicit override", () => {
  assert.equal(detectProvider(config, { host: "github.com" }), "github");
  assert.equal(detectProvider(config, { host: "gitlab.in-soft.co.kr" }), "gitlab");
  assert.throws(() => detectProvider(config, { host: "git.corp" }), /forge.provider/);
  assert.equal(detectProvider({ forge: { provider: "github" } }, { host: "git.corp" }), "github");
});

test("api bases: gitlab v4, github.com, GitHub Enterprise; http is refused", () => {
  assert.equal(apiBaseFor("gitlab", config, { host: "gitlab.corp" }), "https://gitlab.corp/api/v4");
  assert.equal(apiBaseFor("github", config, { host: "github.com" }), "https://api.github.com");
  assert.equal(apiBaseFor("github", config, { host: "ghe.corp" }), "https://ghe.corp/api/v3");
  assert.throws(() => assertSecureTransport({ protocol: "http" }, null), /https 또는 ssh/);
  assert.throws(() => assertSecureTransport(null, "http://gitlab.corp/api/v4"), /https/);
});

test("gitlab push options never contain newlines", () => {
  const options = gitlabPushOptions({ target: "main", title: "feat: a\nb", draft: true, labels: ["agent"] });
  assert.ok(options.every((item) => !item.includes("\n")));
  assert.ok(options.includes("merge_request.draft"));
});

function fakeFetch(routes, calls) {
  return async (url, init) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const key = `${init.method} ${new URL(url).pathname}`;
    const value = routes[key];
    if (value === undefined) return new Response("", { status: 404 });
    return new Response(JSON.stringify(value), { status: 200 });
  };
}

test("github: finds an existing PR, otherwise creates one; token goes only in the header", async () => {
  const calls = [];
  const fetchImpl = fakeFetch({
    "GET /repos/acme/app/pulls": [],
    "POST /repos/acme/app/pulls": { html_url: "https://github.com/acme/app/pull/7", number: 7, head: { sha: "abc" }, state: "open" },
  }, calls);
  const result = await ensureChangeRequestViaApi({ provider: "github", apiBase: "https://api.github.com", project: "acme/app", branch: "agent/x", target: "main", title: "feat: x", body: "b", token: "T", fetchImpl });
  assert.equal(result.number, 7);
  assert.equal(result.created, true);
  assert.equal(calls[0].headers.Authorization, "Bearer T");
  assert.ok(calls.every((call) => !call.url.includes("T&") && !call.url.endsWith("T")));
});

test("gitlab: two open MRs for one branch stop for a human", async () => {
  const fetchImpl = fakeFetch({ "GET /api/v4/projects/team%2Fapp/merge_requests": [{ iid: 1 }, { iid: 2 }] }, []);
  await assert.rejects(
    ensureChangeRequestViaApi({ provider: "gitlab", apiBase: "https://gitlab.corp/api/v4", project: "team/app", branch: "agent/x", target: "main", title: "t", body: "b", token: "T", fetchImpl }),
    /사람이 정리/,
  );
});

test("publish confirms only when the change request head equals the pushed commit", async () => {
  const pushes = [];
  const base = {
    provider: "gitlab", config, remote: { protocol: "https", host: "gitlab.corp", path: "team/app" }, remoteName: "origin",
    branch: "agent/x", target: "main", title: "feat: x", body: "b", labels: [], cwd: ".", pushImpl: (args) => pushes.push(args),
    env: { GITLAB_TOKEN: "T" },
  };
  const mr = (sha) => fakeFetch({ "GET /api/v4/projects/team%2Fapp/merge_requests": [{ web_url: "u", iid: 3, sha, state: "opened" }] }, []);
  assert.equal((await publish({ ...base, commitSha: "abc", fetchImpl: mr("abc") })).status, "confirmed");
  assert.equal((await publish({ ...base, commitSha: "abc", fetchImpl: mr("def") })).status, "pushed-unconfirmed");
  assert.ok(pushes.every((args) => !args.includes("--force") && args.includes("HEAD:refs/heads/agent/x")));
  const noToken = await publish({ ...base, env: {}, commitSha: "abc", fetchImpl: mr("abc") });
  assert.equal(noToken.status, "pushed-unconfirmed");
  assert.ok(pushes.at(-1).includes("merge_request.create"));
});

test("CI context: GitLab MR, GitHub PR, and default-branch pushes", () => {
  assert.deepEqual(
    ciContext({ GITLAB_CI: "true", CI_MERGE_REQUEST_IID: "4", CI_MERGE_REQUEST_DIFF_BASE_SHA: "b", CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: "agent/x" }, {}),
    { kind: "change-request", base: "b", branch: "agent/x" },
  );
  assert.deepEqual(
    ciContext({ GITHUB_ACTIONS: "true" }, { pull_request: { base: { sha: "b" }, head: { ref: "agent/x" } } }),
    { kind: "change-request", base: "b", branch: "agent/x" },
  );
  assert.equal(ciContext({ GITHUB_ACTIONS: "true", GITHUB_REF_NAME: "main" }, { before: "0000000" }).base, null);
  assert.throws(() => ciContext({}, {}), /CI 환경/);
});
