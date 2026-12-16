// GitLab / GitHub adapters. Each adapter only pushes the task branch and opens or finds one
// change request (GitLab MR, GitHub PR). Merging is never done here.
import { spawnSync } from "node:child_process";

const TOKEN_ENV = { gitlab: "GITLAB_TOKEN", github: "GITHUB_TOKEN" };

/** Parses https or ssh remotes into { host, path }. Credentials in the URL are rejected. */
export function parseRemote(url) {
  if (!url) return null;
  const ssh = url.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/);
  if (ssh) return { protocol: "ssh", host: ssh[1], path: ssh[2] };
  const parsed = new URL(url);
  if (parsed.username || parsed.password) throw new Error("원격 URL에 인증정보가 들어 있습니다. credential helper나 SSH를 쓰세요.");
  return { protocol: parsed.protocol.replace(":", ""), host: parsed.host, path: parsed.pathname.replace(/^\//, "").replace(/\.git\/?$/, "") };
}

export function detectProvider(config, remote) {
  if (config.forge.provider !== "auto") return config.forge.provider;
  const host = remote?.host ?? "";
  if (/(^|\.)github\.com$/i.test(host)) return "github";
  if (/(^|\.)gitlab\.com$/i.test(host) || /gitlab/i.test(host)) return "gitlab";
  throw new Error(`원격 호스트 ${host || "(없음)"}의 종류를 알 수 없습니다. forge.provider를 "gitlab" 또는 "github"로 지정하세요.`);
}

/** Rejects plaintext transport for both git and API traffic. */
export function assertSecureTransport(remote, apiBase) {
  if (remote && !["https", "ssh"].includes(remote.protocol)) throw new Error(`git 원격이 ${remote.protocol}입니다. https 또는 ssh만 허용합니다.`);
  if (apiBase && !apiBase.startsWith("https://")) throw new Error(`API 주소가 https가 아닙니다: ${apiBase}`);
}

export function apiBaseFor(provider, config, remote) {
  const web = (config.forge.url || `https://${remote.host}`).replace(/\/$/, "");
  if (provider === "gitlab") return `${web}/api/v4`;
  return /^https:\/\/github\.com$/i.test(web) ? "https://api.github.com" : `${web}/api/v3`;
}

export function projectPath(config, remote) {
  return config.forge.project || remote.path;
}

async function api(fetchImpl, method, url, token, provider, body) {
  const headers = provider === "gitlab"
    ? { "PRIVATE-TOKEN": token, "Content-Type": "application/json" }
    : { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" };
  const response = await fetchImpl(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${provider} API ${method} ${new URL(url).pathname} 실패: HTTP ${response.status}`);
  return text ? JSON.parse(text) : null;
}

function normalizeChangeRequest(provider, item) {
  if (!item) return null;
  return provider === "gitlab"
    ? { url: item.web_url, number: item.iid, headSha: item.sha, state: item.state }
    : { url: item.html_url, number: item.number, headSha: item.head?.sha, state: item.state };
}

/** Finds the open change request for branch -> target, or creates it. Requires a token. */
export async function ensureChangeRequestViaApi({ provider, apiBase, project, branch, target, title, body, draft, labels = [], token, fetchImpl = globalThis.fetch }) {
  if (provider === "gitlab") {
    const base = `${apiBase}/projects/${encodeURIComponent(project)}/merge_requests`;
    const query = new URLSearchParams({ source_branch: branch, target_branch: target, state: "opened" });
    const existing = await api(fetchImpl, "GET", `${base}?${query}`, token, provider);
    if (existing?.length === 1) return { ...normalizeChangeRequest(provider, existing[0]), created: false };
    if (existing?.length > 1) throw new Error(`열린 MR이 ${existing.length}개입니다. 사람이 정리해야 합니다.`);
    const created = await api(fetchImpl, "POST", base, token, provider, {
      source_branch: branch, target_branch: target, title: draft ? `Draft: ${title}` : title,
      description: body, labels: labels.join(","), remove_source_branch: true, squash: true,
    });
    return { ...normalizeChangeRequest(provider, created), created: true };
  }
  const [owner] = project.split("/");
  const base = `${apiBase}/repos/${project}/pulls`;
  const query = new URLSearchParams({ head: `${owner}:${branch}`, base: target, state: "open" });
  const existing = await api(fetchImpl, "GET", `${base}?${query}`, token, provider);
  if (existing?.length === 1) return { ...normalizeChangeRequest(provider, existing[0]), created: false };
  if (existing?.length > 1) throw new Error(`열린 PR이 ${existing.length}개입니다. 사람이 정리해야 합니다.`);
  const created = await api(fetchImpl, "POST", base, token, provider, { title, head: branch, base: target, body, draft: Boolean(draft) });
  if (labels.length) {
    await api(fetchImpl, "POST", `${apiBase}/repos/${project}/issues/${created.number}/labels`, token, provider, { labels }).catch(() => null);
  }
  return { ...normalizeChangeRequest(provider, created), created: true };
}

/** GitLab push options open the MR during push when no API token is available. Options cannot hold newlines. */
export function gitlabPushOptions({ target, title, draft, labels = [] }) {
  const options = ["merge_request.create", `merge_request.target=${target}`, `merge_request.title=${title.replace(/\s+/g, " ")}`, "merge_request.remove_source_branch"];
  if (draft) options.push("merge_request.draft");
  for (const label of labels) options.push(`merge_request.label=${label}`);
  return options.flatMap((option) => ["-o", option]);
}

function ghAvailable() {
  const result = spawnSync("gh", ["--version"], { encoding: "utf8" });
  return !result.error && result.status === 0;
}

function ensureChangeRequestViaGh({ branch, target, title, body, draft, cwd }) {
  const view = spawnSync("gh", ["pr", "view", branch, "--json", "url,number,headRefOid,state"], { cwd, encoding: "utf8" });
  if (view.status === 0) {
    const pr = JSON.parse(view.stdout);
    return { url: pr.url, number: pr.number, headSha: pr.headRefOid, state: pr.state.toLowerCase(), created: false };
  }
  const args = ["pr", "create", "--base", target, "--head", branch, "--title", title, "--body-file", "-"];
  if (draft) args.push("--draft");
  const create = spawnSync("gh", args, { cwd, input: body, encoding: "utf8" });
  if (create.status !== 0) throw new Error(`gh pr create 실패: ${(create.stderr || "").trim()}`);
  const again = spawnSync("gh", ["pr", "view", branch, "--json", "url,number,headRefOid,state"], { cwd, encoding: "utf8" });
  if (again.status !== 0) return { url: create.stdout.trim(), headSha: null, created: true };
  const pr = JSON.parse(again.stdout);
  return { url: pr.url, number: pr.number, headSha: pr.headRefOid, state: pr.state.toLowerCase(), created: true };
}

/**
 * Pushes the branch and opens/finds the change request. Returns { status, url, reason } where
 * status is "confirmed" only when an open request points at exactly `commitSha`.
 */
export async function publish({ provider, config, remote, remoteName, branch, target, commitSha, title, body, labels, cwd, pushImpl, fetchImpl, env = process.env }) {
  const apiBase = apiBaseFor(provider, config, remote);
  assertSecureTransport(remote, apiBase);
  const token = env[TOKEN_ENV[provider]];
  const draft = config.forge.createAs === "draft";
  const pushArgs = ["push", "-u", remoteName, `HEAD:refs/heads/${branch}`];
  if (provider === "gitlab" && !token) pushArgs.push(...gitlabPushOptions({ target, title, draft, labels }));
  pushImpl(pushArgs);

  let request = null;
  try {
    if (token) {
      request = await ensureChangeRequestViaApi({ provider, apiBase, project: projectPath(config, remote), branch, target, title, body, draft, labels, token, fetchImpl });
    } else if (provider === "github" && ghAvailable()) {
      request = ensureChangeRequestViaGh({ branch, target, title, body, draft, cwd });
    } else {
      return { status: "pushed-unconfirmed", url: null, reason: `${TOKEN_ENV[provider]}가 없어 ${provider === "gitlab" ? "MR" : "PR"} 존재를 확인하지 못했습니다. 웹에서 확인하세요.` };
    }
  } catch (error) {
    return { status: "pushed-unconfirmed", url: null, reason: error.message };
  }
  if (request.headSha && request.headSha !== commitSha) {
    return { status: "pushed-unconfirmed", url: request.url, reason: `변경 요청의 head(${request.headSha.slice(0, 12)})가 push한 커밋(${commitSha.slice(0, 12)})과 다릅니다.` };
  }
  return { status: "confirmed", url: request.url, number: request.number, created: request.created };
}
