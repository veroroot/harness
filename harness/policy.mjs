// Pure policy functions shared by the local CLI and CI. No git, network, or file-system access here.

export const MODES = ["feature", "protected"];
export const APPROVALS = ["protected-path", "dependency"];
const TASK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizePath(value) {
  return String(value).replaceAll("\\", "/").replace(/^\.\//, "");
}

/** `*` stays inside one segment, `**` spans segments, and `**\/` also matches zero directories. */
export function globToRegExp(pattern) {
  let source = "";
  const text = normalizePath(pattern);
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "*" && text[index + 1] === "*") {
      if (text[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

export function matchesAny(file, patterns = []) {
  const path = normalizePath(file);
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}

export function validateTaskId(id) {
  return typeof id === "string" && TASK_ID.test(id);
}

export function parseTask(content) {
  const match = String(content).match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\s*\r?\n|$)/);
  if (!match) throw new Error("작업 MD는 --- 사이의 JSON front matter로 시작해야 합니다.");
  try {
    return JSON.parse(match[1]);
  } catch (error) {
    throw new Error(`작업 MD front matter가 올바른 JSON이 아닙니다: ${error.message}`);
  }
}

/** Returns a list of problems; an empty list means the task is usable. */
export function validateTask(task, config) {
  const problems = [];
  if (!validateTaskId(task.id)) problems.push("id는 소문자 kebab-case여야 합니다.");
  if (!task.title?.trim()) problems.push("title이 비어 있습니다.");
  if (task.status !== "approved") problems.push('status가 "approved"가 아닙니다. 사람이 승인한 작업만 시작합니다.');
  if (!MODES.includes(task.mode)) problems.push(`mode는 ${MODES.join(" 또는 ")}여야 합니다.`);
  if (!Array.isArray(task.allowedPaths) || task.allowedPaths.length === 0) problems.push("allowedPaths가 비어 있습니다.");
  if (!Array.isArray(task.approvals ?? [])) problems.push("approvals는 배열이어야 합니다.");
  const unknown = (task.approvals ?? []).filter((item) => !APPROVALS.includes(item));
  if (unknown.length) problems.push(`알 수 없는 approvals: ${unknown.join(", ")}`);
  for (const path of task.allowedPaths ?? []) {
    const normalized = normalizePath(path);
    if (normalized.startsWith("/") || /^[a-z]:/i.test(normalized) || normalized.split("/").includes("..")) {
      problems.push(`allowedPaths에는 저장소 상대 경로만 쓸 수 있습니다: ${path}`);
    }
  }
  if (task.mode === "protected" && !(task.approvals ?? []).includes("protected-path")) {
    problems.push('protected 모드는 approvals에 "protected-path"가 필요합니다.');
  }
  if (task.mode === "protected" && !task.declaredBy?.trim()) {
    problems.push("protected 모드는 모드를 선언한 사람(declaredBy)을 적어야 합니다.");
  }
  return problems;
}

/**
 * Compares the actual change set with the task. `changes` is [{ path, status }] where status is
 * the first letter of `git diff --name-status` (A, M, D, R...).
 */
export function evaluateChanges({ changes, task, config, dependencyChanged = null }) {
  const errors = [];
  const warnings = [];
  const files = [...new Set(changes.map((change) => normalizePath(change.path)))].sort();
  const approvals = task.approvals ?? [];
  const taskFile = `${config.taskDir}/${task.id}.md`;

  const outside = files.filter((file) => file !== taskFile && !matchesAny(file, task.allowedPaths));
  if (outside.length) errors.push(`작업 범위(allowedPaths) 밖 변경: ${outside.join(", ")}`);

  const protectedFiles = files.filter((file) => matchesAny(file, config.paths.protected));
  if (protectedFiles.length && task.mode !== "protected") {
    errors.push(`보호 경로 변경에는 사람이 선언한 protected 작업이 필요합니다: ${protectedFiles.join(", ")}`);
  }

  const dependencyFiles = files.filter((file) => matchesAny(file, config.paths.dependency));
  const dependencyTouched = dependencyChanged ?? dependencyFiles.length > 0;
  if (dependencyTouched && !approvals.includes("dependency")) {
    errors.push(`의존성 변경에는 "dependency" 승인이 필요합니다: ${dependencyFiles.join(", ")}`);
  }

  const testChange = evaluateTestChange({ changes, task, config });
  if (testChange.missing) {
    const message = "제품 코드가 바뀌었는데 테스트 변경도 testsNotNeeded 사유도 없습니다.";
    (config.policy.testChange === "fail" ? errors : warnings).push(message);
  }
  if (testChange.deleted.length) warnings.push(`삭제된 테스트 파일(리뷰어 확인 필요): ${testChange.deleted.join(", ")}`);

  return { errors, warnings, files, protectedFiles, dependencyFiles };
}

export function evaluateTestChange({ changes, task, config }) {
  const isTest = (path) => matchesAny(path, config.paths.tests);
  const sourceChanged = changes.some((change) => matchesAny(change.path, config.paths.source) && !isTest(change.path));
  const testChanged = changes.some((change) => isTest(change.path) && change.status !== "D");
  const deleted = changes.filter((change) => isTest(change.path) && change.status === "D").map((change) => normalizePath(change.path));
  const reason = typeof task.testsNotNeeded === "string" && task.testsNotNeeded.trim();
  return { missing: sourceChanged && !testChanged && !reason, deleted };
}

/** True when any dependency-like section differs between two package.json texts (null = file absent). */
export function packageDependenciesDiffer(beforeText, afterText) {
  const keys = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  const parse = (text) => (text ? JSON.parse(text) : {});
  const before = parse(beforeText);
  const after = parse(afterText);
  return keys.some((key) => JSON.stringify(before[key] ?? {}) !== JSON.stringify(after[key] ?? {}));
}

// Values are never returned, only the kind, file, and line.
const SECRET_PATTERNS = [
  [/glpat-[A-Za-z0-9_-]{20,}/, "GitLab 토큰"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, "GitHub 토큰"],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/, "GitHub fine-grained 토큰"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS 액세스 키"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "개인 키"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "Slack 토큰"],
  [/\bsk-[A-Za-z0-9_-]{20,}/, "API 비밀 키"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "JWT"],
  [/(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|비밀번호)["']?\s*[:=]\s*["'][^"'\s<>${}]{8,}["']/i, "비밀정보 값 할당"],
  [/[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"<>${}]+@/i, "URL 안 인증정보"],
];

export function secretKinds(line, allowMarker) {
  const text = String(line ?? "");
  if (allowMarker && text.includes(allowMarker)) return [];
  return SECRET_PATTERNS.filter(([pattern]) => pattern.test(text)).map(([, kind]) => kind);
}

/** Scans only the added lines of a `git diff --unified=0` text. */
export function scanDiffForSecrets(diffText, allowMarker) {
  const findings = [];
  let file = null;
  let line = 0;
  for (const raw of String(diffText ?? "").split("\n")) {
    const text = raw.replace(/\r$/, "");
    if (text.startsWith("+++ ")) {
      file = text === "+++ /dev/null" ? null : text.slice(4).replace(/^b\//, "");
      continue;
    }
    if (text.startsWith("--- ") || text.startsWith("diff --git")) continue;
    if (text.startsWith("@@")) {
      line = Number(text.match(/\+(\d+)/)?.[1] ?? 0);
      continue;
    }
    if (text.startsWith("+") && file) {
      for (const kind of secretKinds(text.slice(1), allowMarker)) findings.push({ file, line, kind });
      line += 1;
    }
  }
  return findings;
}

export function scanTextForSecrets(text, file, allowMarker) {
  const findings = [];
  String(text ?? "").split(/\r?\n/).forEach((line, index) => {
    for (const kind of secretKinds(line, allowMarker)) findings.push({ file, line: index + 1, kind });
  });
  return findings;
}

/** Validates the single harness config; throws with every problem at once. */
export function validateConfig(config) {
  const problems = [];
  if (config.version !== 2) problems.push("version은 2여야 합니다.");
  for (const key of ["defaultBranch", "branchPrefix", "taskDir"]) {
    if (typeof config[key] !== "string" || !config[key]) problems.push(`${key}가 필요합니다.`);
  }
  for (const key of ["protected", "dependency", "source", "tests"]) {
    if (!Array.isArray(config.paths?.[key])) problems.push(`paths.${key}는 배열이어야 합니다.`);
  }
  if (!["warn", "fail"].includes(config.policy?.testChange)) problems.push('policy.testChange는 "warn" 또는 "fail"이어야 합니다.');
  if (!["auto", "gitlab", "github"].includes(config.forge?.provider)) problems.push('forge.provider는 "auto", "gitlab", "github" 중 하나입니다.');
  if (config.forge?.url && !/^https:\/\//.test(config.forge.url)) problems.push("forge.url은 https://여야 합니다(평문 HTTP 금지).");
  if (!Array.isArray(config.checks) || config.checks.length === 0) problems.push("checks가 하나 이상 필요합니다.");
  for (const check of config.checks ?? []) {
    if (!check.name || !Array.isArray(check.command) || check.command.length === 0) problems.push(`check에는 name과 command 배열이 필요합니다: ${JSON.stringify(check)}`);
    if (!Array.isArray(check.scope) || check.scope.some((scope) => !["local", "ci"].includes(scope))) problems.push(`check ${check.name}: scope는 ["local"], ["ci"] 또는 둘 다입니다.`);
    if (!Number.isInteger(check.timeoutMs) || check.timeoutMs < 1000) problems.push(`check ${check.name}: timeoutMs는 1000 이상의 정수입니다.`);
  }
  const forbidden = ["secretScan", "protectedPaths", "allowDirectPush", "autoMerge", "skipChecks"];
  for (const key of forbidden) if (key in config || key in (config.policy ?? {})) problems.push(`안전 불변식은 설정으로 바꿀 수 없습니다: ${key}`);
  if (problems.length) throw new Error(`harness.config.json 오류:\n- ${problems.join("\n- ")}`);
  return config;
}
