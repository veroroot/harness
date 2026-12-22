#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addedLinesDiff, committedChanges, currentBranch, git, gitOk, mergeBase, readAt, readWorking,
  remoteUrl, runGit, untrackedFiles, workingTreeChanges,
} from "./git.mjs";
import {
  evaluateChanges, matchesAny, packageDependenciesDiffer, parseTask, scanDiffForSecrets,
  scanTextForSecrets, validateConfig, validateTask, validateTaskId,
} from "./policy.mjs";
import { detectProvider, parseRemote, publish } from "./forge.mjs";
import { runChecks, treeFingerprint } from "./verify.mjs";

const ROOT = process.env.HARNESS_ROOT ? resolve(process.env.HARNESS_ROOT) : resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUN_DIR = join(ROOT, ".harness", "runs");
const LOG_DIR = join(ROOT, ".harness", "logs");

function loadConfig() {
  return validateConfig(JSON.parse(readFileSync(join(ROOT, "harness.config.json"), "utf8")));
}

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    if (!args[index].startsWith("--")) throw new Error(`알 수 없는 인자: ${args[index]}`);
    const key = args[index].slice(2);
    const next = args[index + 1];
    if (next === undefined || next.startsWith("--")) values[key] = true;
    else { values[key] = next; index += 1; }
  }
  return values;
}

function taskPath(config, id) {
  return join(ROOT, config.taskDir, `${id}.md`);
}

function loadTask(config, id) {
  if (!validateTaskId(id)) throw new Error(`작업 id 형식 오류: ${id}`);
  const path = taskPath(config, id);
  if (!existsSync(path)) throw new Error(`작업 MD가 없습니다: ${config.taskDir}/${id}.md`);
  const content = readFileSync(path, "utf8");
  const task = parseTask(content);
  if (task.id !== id) throw new Error(`작업 MD id(${task.id})가 ${id}와 다릅니다.`);
  return { task, content };
}

function taskIdFromBranch(config, branch) {
  if (!branch.startsWith(config.branchPrefix)) throw new Error(`작업 브랜치는 ${config.branchPrefix}<작업 id> 형식이어야 합니다(현재: ${branch || "detached"}).`);
  return branch.slice(config.branchPrefix.length);
}

function remoteName(config) {
  return config.forge.remote ?? "origin";
}

function targetRef(config) {
  const remote = remoteName(config);
  return gitOk(["rev-parse", "--verify", "--quiet", `${remote}/${config.defaultBranch}`], ROOT) ? `${remote}/${config.defaultBranch}` : config.defaultBranch;
}

function readState(id) {
  const path = join(RUN_DIR, `${id}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function writeState(id, patch) {
  mkdirSync(RUN_DIR, { recursive: true });
  const next = { ...readState(id), ...patch, updatedAt: new Date().toISOString() };
  writeFileSync(join(RUN_DIR, `${id}.json`), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

function dependencyChanged(dependencyFiles, readBefore, readAfter) {
  if (dependencyFiles.length === 0) return false;
  if (dependencyFiles.some((file) => !file.endsWith("package.json"))) return true;
  return dependencyFiles.some((file) => packageDependenciesDiffer(readBefore(file), readAfter(file)));
}

function printFindings({ errors, warnings, secrets }) {
  for (const finding of secrets) console.error(`FAIL 비밀정보 의심 ${finding.kind}: ${finding.file}:${finding.line}`);
  for (const error of errors) console.error(`FAIL ${error}`);
  for (const warning of warnings) console.warn(`WARN ${warning}`);
}

/** Local policy: working tree against the merge base with the target branch. */
function localPolicy(config) {
  const branch = currentBranch(ROOT);
  const id = taskIdFromBranch(config, branch);
  const { task, content } = loadTask(config, id);
  const problems = validateTask(task, config);
  const base = mergeBase("HEAD", targetRef(config), ROOT);
  const changes = workingTreeChanges(base, ROOT);
  const dependencyFiles = changes.map((change) => change.path).filter((path) => matchesAny(path, config.paths.dependency));
  const result = evaluateChanges({
    changes, task, config,
    dependencyChanged: dependencyChanged(dependencyFiles, (file) => readAt(base, file, ROOT), (file) => readWorking(file, ROOT)),
  });
  const marker = config.policy.secretAllowMarker;
  const secrets = scanDiffForSecrets(addedLinesDiff(base, null, ROOT), marker);
  for (const file of untrackedFiles(ROOT)) secrets.push(...scanTextForSecrets(readWorking(file, ROOT), file, marker));
  const errors = [...problems.map((problem) => `작업 MD: ${problem}`), ...result.errors];
  if (changes.length === 0) errors.push("변경 사항이 없습니다.");
  return { id, task, content, base, branch, changes, errors, warnings: result.warnings, secrets, passed: errors.length === 0 && secrets.length === 0 };
}

function commandNew(config, args) {
  const values = parseArgs(args);
  if (!validateTaskId(values.id)) throw new Error("--id는 소문자 kebab-case입니다(예: login-error-message).");
  if (typeof values.title !== "string") throw new Error("--title이 필요합니다.");
  const mode = values.mode ?? "feature";
  const path = taskPath(config, values.id);
  if (existsSync(path)) throw new Error(`이미 있습니다: ${config.taskDir}/${values.id}.md`);
  const template = readFileSync(join(ROOT, "harness", "TASK-TEMPLATE.md"), "utf8");
  const metadata = {
    id: values.id,
    title: values.title,
    status: mode === "feature" ? "approved" : "draft",
    mode,
    allowedPaths: typeof values.paths === "string" ? values.paths.split(",").map((item) => item.trim()).filter(Boolean) : [],
    approvals: mode === "protected" ? ["protected-path"] : [],
    ...(mode === "protected" ? { declaredBy: "" } : {}),
    commitType: values.type ?? "feat",
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, template.replace("{{metadata}}", JSON.stringify(metadata, null, 2)).replaceAll("{{title}}", values.title), "utf8");
  console.log(`CREATED ${config.taskDir}/${values.id}.md (status: ${metadata.status})`);
  if (mode === "protected") console.log("protected 작업은 사람이 declaredBy를 채우고 status를 approved로 바꿔야 시작할 수 있습니다.");
}

function commandStart(config, args) {
  const { task: id } = parseArgs(args);
  const { task } = loadTask(config, id);
  const problems = validateTask(task, config);
  if (problems.length) throw new Error(`작업 MD를 고친 뒤 다시 실행하세요:\n- ${problems.join("\n- ")}`);
  const taskFile = `${config.taskDir}/${id}.md`;
  const dirty = [...workingTreeChanges("HEAD", ROOT)].map((change) => change.path).filter((path) => path !== taskFile);
  if (dirty.length) throw new Error(`작업 MD 외 변경이 있어 시작하지 않습니다: ${dirty.join(", ")}`);
  const remote = remoteName(config);
  if (remoteUrl(remote, ROOT)) git(["fetch", "--prune", remote, config.defaultBranch], ROOT);
  const branch = `${config.branchPrefix}${id}`;
  if (gitOk(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], ROOT)) git(["switch", branch], ROOT);
  else git(["switch", "-c", branch, targetRef(config)], ROOT);
  writeState(id, { status: "started", branch, mode: task.mode });
  console.log(`STARTED ${branch} (${task.mode})`);
}

function commandCheck(config) {
  const result = localPolicy(config);
  printFindings(result);
  console.log(`${result.passed ? "PASS" : "FAIL"} policy ${result.changes.length}개 파일`);
  process.exitCode = result.passed ? 0 : 1;
  return result;
}

async function commandVerify(config, args) {
  const scope = parseArgs(args).scope ?? "local";
  if (!["local", "ci"].includes(scope)) throw new Error("--scope는 local 또는 ci입니다.");
  const outcome = await runChecks(config.checks, { scope, cwd: ROOT, logDir: LOG_DIR, concurrency: config.concurrency ?? 2 });
  process.exitCode = outcome.passed ? 0 : 1;
  return outcome;
}

/** Policy + local checks; reuses a passing run for the identical tree. */
async function reviewTree(config) {
  const policy = localPolicy(config);
  printFindings(policy);
  if (!policy.passed) throw new Error("정책 검사 실패. 위 FAIL을 해결하세요.");
  const fingerprint = treeFingerprint(policy.base, ROOT, config.checks);
  const state = readState(policy.id);
  if (state.verification?.passed && state.fingerprint === fingerprint) {
    console.log("SKIP local checks: 같은 변경 내용으로 이미 통과했습니다.");
    return { policy, verification: state.verification };
  }
  const verification = await runChecks(config.checks, { scope: "local", cwd: ROOT, logDir: LOG_DIR, concurrency: config.concurrency ?? 2 });
  writeState(policy.id, { status: verification.passed ? "reviewed" : "review-failed", fingerprint, verification });
  if (!verification.passed) throw new Error("로컬 검증 실패. commit·push를 하지 않았습니다.");
  return { policy, verification };
}

async function commandReview(config) {
  const { policy } = await reviewTree(config);
  console.log(`REVIEW READY ${policy.branch}: ${policy.changes.length}개 파일. commit·push는 하지 않았습니다.`);
}

function commandSync(config) {
  const remote = remoteName(config);
  git(["fetch", "--prune", remote, config.defaultBranch], ROOT);
  const merged = runGit(["merge", "--no-edit", `${remote}/${config.defaultBranch}`], ROOT);
  if (merged.status !== 0) {
    throw new Error("병합 충돌이 났습니다. 충돌을 해결하고 git add 후 git commit --no-edit을 실행하세요. 강제 push나 rebase로 우회하지 않습니다.");
  }
  console.log(`SYNCED ${remote}/${config.defaultBranch}`);
}

function changeRequestBody(config, task, content, policy, verification) {
  const criteria = content.match(/## 인수 조건\s*\n([\s\S]*?)(?=\n## |\s*$)/)?.[1]?.trim() ?? "- (작업 MD 참조)";
  const checks = verification.results.map((result) => `| ${result.name} | ${result.passed ? "PASS" : "FAIL"} | ${(result.durationMs / 1000).toFixed(1)}s |`);
  return [
    `작업 명세: \`${config.taskDir}/${task.id}.md\` · 모드: \`${task.mode}\``,
    "",
    "## 인수 조건",
    "",
    criteria,
    "",
    "## 로컬 검증",
    "",
    "| 검사 | 결과 | 시간 |",
    "|---|---|---|",
    ...checks,
    "",
    "CI가 같은 정책과 전체 빌드·테스트를 다시 실행합니다. 병합은 사람이 합니다.",
    ...(policy.warnings.length ? ["", "## 경고", "", ...policy.warnings.map((warning) => `- ${warning}`)] : []),
    ...(task.risks ? ["", "## 남은 위험", "", `- ${task.risks}`] : []),
  ].join("\n");
}

async function commandFinish(config) {
  const remote = remoteName(config);
  if (!remoteUrl(remote, ROOT)) throw new Error(`원격 ${remote}가 없습니다.`);
  git(["fetch", "--prune", remote, config.defaultBranch], ROOT);
  if (!gitOk(["merge-base", "--is-ancestor", `${remote}/${config.defaultBranch}`, "HEAD"], ROOT)) {
    throw new Error(`${remote}/${config.defaultBranch}가 앞서 있습니다. npm run harness -- sync 후 다시 실행하세요.`);
  }
  const remoteInfo = parseRemote(remoteUrl(remote, ROOT));
  const provider = detectProvider(config, remoteInfo);
  const { policy, verification } = await reviewTree(config);
  const { task, content } = policy;
  git(["add", "--all"], ROOT);
  if (runGit(["diff", "--cached", "--quiet"], ROOT).status !== 0) {
    git(["commit", "-m", `${task.commitType ?? "feat"}: ${task.title}`], ROOT);
  }
  const commitSha = git(["rev-parse", "HEAD"], ROOT);
  writeState(policy.id, { status: "committed", commitSha, provider });
  const result = await publish({
    provider, config, remote: remoteInfo, remoteName: remote, branch: policy.branch, target: config.defaultBranch, commitSha,
    title: `${task.commitType ?? "feat"}: ${task.title}`, body: changeRequestBody(config, task, content, policy, verification),
    labels: config.forge.labels ?? [], cwd: ROOT,
    pushImpl: (args) => git(args, ROOT, { timeout: 180_000 }),
  });
  writeState(policy.id, { status: result.status === "confirmed" ? "change-request-confirmed" : "pushed-unconfirmed", changeRequest: result });
  console.log(`PUSHED ${policy.branch} ${commitSha.slice(0, 12)}`);
  if (result.status === "confirmed") console.log(`${provider === "gitlab" ? "MR" : "PR"} ${result.created ? "생성" : "갱신"}: ${result.url}`);
  else {
    console.warn(`WARN ${result.reason}`);
    process.exitCode = 2;
  }
  console.log("다음 단계: CI 결과와 리뷰를 사람이 확인하고 병합합니다. 에이전트는 병합하지 않습니다.");
}

function readEvent() {
  const path = process.env.GITHUB_EVENT_PATH;
  return path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/** Resolves what CI is checking: a change request (MR/PR) or a push to the default branch. */
export function ciContext(env = process.env, event = readEvent(), values = {}) {
  const zero = /^0+$/;
  if (values.base) return { kind: values.branch ? "change-request" : "push", base: values.base, branch: values.branch ?? null };
  if (env.GITLAB_CI) {
    if (env.CI_MERGE_REQUEST_IID) return { kind: "change-request", base: env.CI_MERGE_REQUEST_DIFF_BASE_SHA, branch: env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME };
    return { kind: "push", base: zero.test(env.CI_COMMIT_BEFORE_SHA ?? "0") ? null : env.CI_COMMIT_BEFORE_SHA, branch: env.CI_COMMIT_BRANCH };
  }
  if (env.GITHUB_ACTIONS) {
    if (event.pull_request) return { kind: "change-request", base: event.pull_request.base.sha, branch: event.pull_request.head.ref };
    return { kind: "push", base: zero.test(event.before ?? "0") ? null : event.before, branch: env.GITHUB_REF_NAME };
  }
  throw new Error("CI 환경을 알 수 없습니다. --base <sha> [--branch <이름>]을 지정하세요.");
}

/** CI policy: committed changes only. This is the authoritative check; local check is feedback. */
function commandCi(config, args) {
  const context = ciContext(process.env, readEvent(), parseArgs(args));
  const marker = config.policy.secretAllowMarker;
  if (context.kind === "push") {
    const base = context.base ?? (gitOk(["rev-parse", "--verify", "--quiet", "HEAD~1"], ROOT) ? "HEAD~1" : null);
    const secrets = base ? scanDiffForSecrets(addedLinesDiff(base, "HEAD", ROOT), marker) : [];
    printFindings({ errors: [], warnings: [], secrets });
    console.log(`${secrets.length ? "FAIL" : "PASS"} push 비밀정보 스캔`);
    process.exitCode = secrets.length ? 1 : 0;
    return;
  }
  const errors = [];
  let warnings = [];
  const base = mergeBase(context.base, "HEAD", ROOT);
  const changes = committedChanges(base, "HEAD", ROOT);
  const secrets = scanDiffForSecrets(addedLinesDiff(base, "HEAD", ROOT), marker);
  if (!context.branch?.startsWith(config.branchPrefix)) {
    errors.push(`작업 브랜치가 아닙니다(${context.branch}). 사람이 만든 변경도 ${config.branchPrefix}<작업 id> 브랜치와 작업 MD로 올립니다.`);
  } else {
    const id = context.branch.slice(config.branchPrefix.length);
    const content = readAt("HEAD", `${config.taskDir}/${id}.md`, ROOT);
    if (!content) errors.push(`작업 MD가 커밋에 없습니다: ${config.taskDir}/${id}.md`);
    else {
      const task = parseTask(content);
      errors.push(...validateTask(task, config).map((problem) => `작업 MD: ${problem}`));
      const dependencyFiles = changes.map((change) => change.path).filter((path) => matchesAny(path, config.paths.dependency));
      const result = evaluateChanges({
        changes, task, config,
        dependencyChanged: dependencyChanged(dependencyFiles, (file) => readAt(base, file, ROOT), (file) => readAt("HEAD", file, ROOT)),
      });
      errors.push(...result.errors);
      warnings = result.warnings;
      if (result.protectedFiles.length) warnings.push(`보호 경로 변경: CODEOWNERS 승인이 병합 조건입니다(${result.protectedFiles.join(", ")}).`);
    }
  }
  printFindings({ errors, warnings, secrets });
  const passed = errors.length === 0 && secrets.length === 0;
  console.log(`${passed ? "PASS" : "FAIL"} change-request 정책 (${changes.length}개 파일)`);
  process.exitCode = passed ? 0 : 1;
}

function commandDoctor(config) {
  const remote = remoteName(config);
  const url = remoteUrl(remote, ROOT);
  console.log(`PASS config (checks local ${config.checks.filter((c) => c.scope.includes("local")).length}개 · ci ${config.checks.filter((c) => c.scope.includes("ci")).length}개)`);
  if (!url) { console.log(`WARN 원격 ${remote} 없음`); return; }
  const info = parseRemote(url);
  const provider = detectProvider(config, info);
  console.log(`PASS forge ${provider} (${info.protocol}://${info.host}/${info.path})`);
  if (!["https", "ssh"].includes(info.protocol)) { console.error(`FAIL git 원격이 ${info.protocol}입니다.`); process.exitCode = 1; }
  const tokenName = provider === "gitlab" ? "GITLAB_TOKEN" : "GITHUB_TOKEN";
  console.log(`${process.env[tokenName] ? "PASS" : "WARN"} ${tokenName} ${process.env[tokenName] ? "설정됨(값은 출력하지 않음)" : "없음: MR/PR 생성 확인이 제한됩니다"}`);
}

const COMMANDS = {
  new: commandNew, start: commandStart, check: commandCheck, verify: commandVerify,
  review: commandReview, sync: commandSync, finish: commandFinish, ci: commandCi, doctor: commandDoctor,
};

const HELP = `사용법: npm run harness -- <명령>
  new --id <id> --title <제목> [--mode protected] [--paths a/**,b/**]  작업 MD 생성
  start --task <id>      최신 기본 브랜치에서 작업 브랜치 생성
  check                  로컬 정책(범위·보호 경로·의존성·테스트·비밀정보)
  verify [--scope ci]    검사 실행(기본 local)
  review                 check + local 검사. commit하지 않음
  sync                   최신 기본 브랜치 병합
  finish                 review → commit → push → MR/PR 생성·확인
  ci [--base <sha> --branch <이름>]  CI 정책 검사(GitLab·GitHub 자동 인식)
  doctor                 설정·원격·토큰 존재 확인`;

async function main() {
  const [name, ...args] = process.argv.slice(2);
  if (!name || name === "help" || !COMMANDS[name]) {
    console.log(HELP);
    if (name && name !== "help") process.exitCode = 1;
    return;
  }
  try {
    await COMMANDS[name](loadConfig(), args);
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  }
}

// import.meta.url은 심볼릭 링크를 푼 경로라서 argv[1]도 같게 풀어 비교한다. 아니면 main()이 조용히 건너뛰어진다.
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) await main();
