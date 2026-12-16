# harness-lite

에이전트가 코드를 바꿀 때 **작업 범위·보호 경로·의존성·테스트·비밀정보**를 검사하고, 로컬 검증 뒤 작업 브랜치를 push해 MR/PR을 여는 경량 하네스다.

요구 분해, 설계, 테스트 작성, 요약은 에이전트가 한다. 반드시 지킬 규칙은 [`AGENTS.md`](AGENTS.md), 설정 값은 [`harness.config.json`](harness.config.json)에 있다.

- Node.js 22 이상, Docker(검사는 컨테이너에서 실행)
- 원격은 https 또는 ssh. URL에 인증정보를 넣지 않는다.
- 토큰은 환경변수만 사용한다. 값은 로그·문서·명령 인자에 남기지 않는다.
- MR/PR 병합과 배포는 사람이 한다.

## 기능

### 작업 단위

작업 하나마다 명세 파일, 브랜치, 변경 요청이 하나씩 대응한다.

| 항목 | 값 |
|---|---|
| 명세 | `tasks/<id>.md` (`taskDir`로 변경 가능) |
| 브랜치 | `agent/<id>` (`branchPrefix`) |
| 변경 요청 | GitLab MR 또는 GitHub PR 하나 |
| 모드 | `feature`(일반), `protected`(보호 경로) |

`id`는 소문자 kebab-case다. 예: `login-error-message`.

### 정책 검사

로컬 `check`와 CI `ci`가 같은 [`harness/policy.mjs`](harness/policy.mjs)로 판정한다. CI가 최종 판정이고, 로컬은 push 전 피드백이다.

- 작업 MD가 승인된 상태인지, 허용 경로가 있는지
- 변경 파일이 `allowedPaths` 안인지 (작업 MD 자신은 항상 허용)
- `paths.protected` 변경이 사람이 선언한 `protected` 작업인지
- 의존성 파일 변경에 `dependency` 승인이 있는지
- `paths.source`가 바뀌면 테스트도 바뀌거나 `testsNotNeeded` 사유가 있는지
- 추가된 줄과 미추적 파일에 비밀정보 패턴이 있는지

로컬은 작업 트리(미추적 파일 포함)를 기본 브랜치와의 merge-base와 비교한다. CI의 MR/PR은 커밋된 변경만 본다. 기본 브랜치 push는 비밀정보 스캔만 한다.

### 검사 실행

[`harness.config.json`](harness.config.json)의 `checks`를 [`harness/verify.mjs`](harness/verify.mjs)가 실행한다.

- `scope`가 `local`이면 `verify`·`review`·`finish`, `ci`이면 CI의 `verify --scope ci`
- 기본 동시성 2. `"parallel": false`인 검사는 병렬 묶음 뒤에 혼자 실행
- 검사별 `timeoutMs`. 화면에는 PASS/FAIL과 소요 시간, 실패 시 마지막 40줄
- 전체 출력은 `.harness/logs/<검사 이름>.log`
- `review` 뒤 같은 트리에서 `finish`를 하면 로컬 검사를 다시 돌리지 않는다. 지문은 HEAD, 작업 트리 diff, 미추적 파일, `checks` 설정의 SHA-256이다. 하나라도 다르면 다시 실행한다. CI는 항상 처음부터 실행한다.

### 브랜치와 MR/PR

[`harness/forge.mjs`](harness/forge.mjs)가 작업 브랜치를 push하고 열린 MR/PR을 찾거나 만든다. 열린 요청의 head가 push한 커밋과 같을 때만 확인(`confirmed`)으로 본다. 병합은 사람이 한다.

| 플랫폼 | 감지 | 토큰이 있을 때 | 토큰이 없을 때 |
|---|---|---|---|
| GitLab | 호스트에 `gitlab`이 있거나 `forge.provider: "gitlab"` | `GITLAB_TOKEN`으로 API 조회·생성 후 커밋 확인 | push option으로 MR 생성. 확인 불가 |
| GitHub | `github.com` 또는 `forge.provider: "github"` | `GITHUB_TOKEN`으로 REST API | `gh` CLI로 PR 생성·확인 |
| GitHub Enterprise | `forge.provider: "github"`와 `forge.url`을 지정 | `{url}/api/v3` | `gh` CLI |

`forge.createAs`가 `draft`이면 GitLab은 제목 앞에 `Draft:`를 붙이고, GitHub는 draft PR로 만든다. `forge.labels`는 생성 시 붙인다.

## 파일 구조

```text
harness-lite/
├─ AGENTS.md                         에이전트가 지킬 규칙과 절차
├─ README.md                         기능, 구조, 사용법 (이 문서)
├─ harness.config.json               유일한 설정
├─ CODEOWNERS                        보호 경로의 사람 승인 (플랫폼이 강제)
├─ package.json                      harness, test 스크립트
├─ .gitignore                        node_modules, .harness, .env
├─ compose.yaml                      검사를 실행하는 verify 컨테이너
├─ .dockerignore
├─ .gitlab-ci.yml                    GitLab: policy, verify
├─ .github/workflows/harness.yml     GitHub: 같은 두 job
├─ harness/
│  ├─ cli.mjs                        명령 진입점
│  ├─ policy.mjs                     범위·보호·의존성·테스트·비밀정보·설정 검증
│  ├─ verify.mjs                     검사 실행, 병렬, 제한 시간, 재사용 지문
│  ├─ forge.mjs                      GitLab MR / GitHub PR
│  ├─ git.mjs                        git 호출과 diff 해석
│  └─ TASK-TEMPLATE.md               작업 MD 템플릿
├─ examples/harness.config.product.json   제품 저장소용 설정 예시
└─ tests/
   ├─ policy.test.mjs
   ├─ verify.test.mjs
   ├─ forge.test.mjs
   └─ workflow.test.mjs              임시 저장소에서 new → ci 흐름
```

실행 중에만 생기는 디렉터리(커밋하지 않음):

| 경로 | 내용 |
|---|---|
| `.harness/runs/<id>.json` | 작업 상태, 브랜치, 검증 지문, MR/PR 결과 |
| `.harness/logs/<name>.log` | 검사 전체 출력 |

## 설정

`harness.config.json`을 읽을 때 형식을 검사한다. `version`은 `2`다. `http://` URL, 알 수 없는 scope, 안전 불변식 키(`secretScan`, `protectedPaths`, `allowDirectPush`, `autoMerge`, `skipChecks`)는 거부한다.

```json
{
  "version": 2,
  "defaultBranch": "main",
  "branchPrefix": "agent/",
  "taskDir": "tasks",
  "concurrency": 2,
  "forge": {
    "provider": "auto",
    "url": "",
    "project": "",
    "remote": "origin",
    "createAs": "ready",
    "labels": []
  },
  "paths": {
    "protected": ["AGENTS.md", "harness.config.json", "harness/**", ".gitlab-ci.yml", ".gitlab/**", ".github/**", "CODEOWNERS"],
    "dependency": ["**/package.json", "**/package-lock.json"],
    "source": ["src/**", "harness/**"],
    "tests": ["tests/**", "**/*.test.*", "**/*.spec.*"]
  },
  "policy": {
    "testChange": "fail",
    "secretAllowMarker": "harness-secret-scan: allow"
  },
  "checks": [
    { "name": "harness-tests", "command": ["docker", "compose", "-f", "compose.yaml", "run", "--rm", "-T", "verify", "node", "--test"], "scope": ["local", "ci"], "timeoutMs": 300000 }
  ]
}
```

| 키 | 의미 |
|---|---|
| `defaultBranch` | MR/PR 대상, `sync`가 병합하는 브랜치 |
| `branchPrefix` | 작업 브랜치 접두사. 기본 `agent/` |
| `taskDir` | 작업 MD 디렉터리 |
| `concurrency` | 동시에 돌릴 검사 수. 기본 2 |
| `forge.provider` | `auto`, `gitlab`, `github` |
| `forge.url` | API 기준 주소. 비우면 원격 호스트의 `https://`. `https://`만 허용 |
| `forge.project` | `group/name`. 비우면 원격 경로 |
| `forge.remote` | git 원격 이름. 기본 `origin` |
| `forge.createAs` | `ready` 또는 `draft` |
| `forge.labels` | 생성 시 붙일 라벨 |
| `paths.protected` | `protected` 작업에서만 수정. 실제 병합 승인은 CODEOWNERS |
| `paths.dependency` | 의존성 파일. `dependency` 승인이 있어야 변경 |
| `paths.source` | 제품 코드. 바뀌면 테스트 변경 또는 사유가 필요 |
| `paths.tests` | 테스트로 인정하는 경로 |
| `policy.testChange` | `fail`(기본) 또는 `warn` |
| `policy.secretAllowMarker` | 이 문자열이 있는 줄은 비밀정보 스캔에서 제외 |
| `checks[].name` | 로그 파일 이름. 검사 간 고유 |
| `checks[].command` | 인자 배열. 셸 문자열로 쓰지 않음 |
| `checks[].scope` | `["local"]`, `["ci"]`, 또는 둘 다 |
| `checks[].timeoutMs` | 1000 이상의 정수(밀리초) |
| `checks[].parallel` | `false`면 직렬. 생략하면 병렬 |

글롭은 `*`가 한 경로 조각, `**`가 여러 조각, `**/`가 디렉터리 0개도 포함한다.

`package.json`은 `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`가 실제로 달라질 때만 의존성 변경이다. lockfile과 그 외 의존성 경로는 내용이 바뀌면 의존성 변경이다.

제품 저장소에서 lint·테스트는 `local`+`ci`, 빌드와 DB 통합은 `ci`만 두는 예는 [`examples/harness.config.product.json`](examples/harness.config.product.json)에 있다.

### 컨테이너 검증

`checks`의 명령은 [`compose.yaml`](compose.yaml)의 `verify` 서비스에서 실행한다. 이 저장소는 소스를 읽기 전용으로 연결하고 네트워크를 끊는다. 호스트에서는 하네스(Node)와 Docker만 실행한다. `Dockerfile`, compose 파일, `.dockerignore`는 보호 경로다.

의존성을 내려받거나 빌드 산출물을 쓰는 제품 저장소는 네트워크 차단을 풀고 쓰기용 볼륨을 추가한다.

## 작업 명세

`new`가 [`harness/TASK-TEMPLATE.md`](harness/TASK-TEMPLATE.md)로 `tasks/<id>.md`를 만든다. front matter는 JSON이다.

```markdown
---
{
  "id": "fix-label",
  "title": "라벨 수정",
  "status": "approved",
  "mode": "feature",
  "allowedPaths": ["src/**", "tests/**"],
  "approvals": [],
  "commitType": "fix"
}
---

# 라벨 수정

## 목표

<관찰 가능한 결과>

## 인수 조건

- [ ] <입력·행동·기대 결과> — 검증: `<테스트>`
```

| 필드 | 의미 |
|---|---|
| `status` | `approved`만 `start`·정책 검사를 통과. `feature`는 생성 시 `approved` |
| `mode` | `feature` 또는 `protected` |
| `allowedPaths` | 저장소 상대 글롭. 절대 경로와 `..`는 거부 |
| `approvals` | `protected-path`, `dependency` |
| `commitType` | 커밋·MR/PR 제목 접두사. 기본 `feat` → `feat: 라벨 수정` |
| `declaredBy` | `protected` 필수. 모드를 선언한 사람 |
| `testsNotNeeded` | 제품 코드를 바꿔도 테스트가 필요 없을 때 사유 |
| `risks` | 있으면 MR/PR 본문의 "남은 위험"에 들어감 |

`protected`로 만들면 `status`는 `draft`, `approvals`는 `["protected-path"]`, `declaredBy`는 빈 문자열이다. 사람이 `declaredBy`를 채우고 `status`를 `approved`로 바꾼 뒤에만 `start`할 수 있다. 에이전트가 모드를 제안하고 받은 동의는 선언이 아니다.

본문은 목표와 인수 조건만 있으면 된다. 범위가 모호하면 `## 범위 밖`, 확인이 필요하면 `## 질문`을 추가한다. 인수 조건 목록은 MR/PR 본문에 그대로 실린다.

## 사용 방법

```powershell
npm test
npm run harness -- doctor
npm run harness -- new --id fix-label --title "라벨 수정" --paths "src/**,tests/**" --type fix
npm run harness -- start --task fix-label
# 구현과 테스트. 빠른 반복은 관련 테스트만 직접 실행한다.
npm run harness -- check
npm run harness -- finish
```

commit·push·MR을 만들지 않을 때는 `finish` 대신 `review`에서 멈춘다.

`finish`가 기본 브랜치가 앞서 있다고 하면 `sync`로 병합하고, 충돌은 작업 브랜치에서 직접 해결한 뒤 다시 `finish`한다. `FAIL`은 코드나 작업 명세를 고쳐 해결한다. 통과시키려고 `allowedPaths`를 넓히거나 검사를 약하게 바꾸지 않는다. `pushed-unconfirmed`이면 push는 됐지만 MR/PR이 확인되지 않은 상태이므로 완료로 보지 않는다.

### 명령

도움말: `npm run harness -- help`

| 명령 | 동작 |
|---|---|
| `new --id <id> --title <제목> [--paths a/**,b/**] [--type feat] [--mode protected]` | 작업 MD 생성. 이미 있으면 실패 |
| `start --task <id>` | 작업 MD 검증 후 `agent/<id>`를 만들거나 전환. 원격이 있으면 기본 브랜치를 fetch. 작업 MD 외 로컬 변경이 있으면 시작하지 않음 |
| `check` | 현재 브랜치의 작업 MD로 로컬 정책 검사. 변경이 없으면 실패 |
| `verify [--scope local\|ci]` | 해당 scope 검사 실행. 기본 `local` |
| `review` | `check`와 local 검사. commit·push 없음 |
| `sync` | `origin/<기본 브랜치>`를 작업 브랜치에 병합. 충돌 시 중단 |
| `finish` | 기본 브랜치가 앞서 있지 않은지 확인 → `review` → `git add --all` → 변경이 있으면 커밋 → push → MR/PR 생성·확인 |
| `ci [--base <sha> --branch <이름>]` | CI 정책. GitLab·GitHub Actions에서는 base와 브랜치를 자동 인식 |
| `doctor` | 설정, 원격 종류(https/ssh), 토큰 존재 여부. 토큰 값은 출력하지 않음 |

`check`와 `review`, `finish`는 브랜치 이름이 `agent/<id>`이고 `tasks/<id>.md`의 `id`와 같을 때 동작한다.

### 종료 코드

| 코드 | 의미 |
|---|---|
| 0 | 성공. `finish`에서는 MR/PR head가 push한 커밋과 일치 |
| 1 | 설정·정책·검사 실패, 또는 알 수 없는 명령 |
| 2 | push는 했으나 MR/PR을 확인하지 못함 (`pushed-unconfirmed`) |

### 비밀정보 스캔

추가된 줄에서 종류만 보고, 값은 출력하지 않는다. GitLab 토큰, GitHub 토큰, AWS 액세스 키, 개인 키, Slack 토큰, API 비밀 키, JWT, `password`/`secret`/`token` 등 값 할당, URL 안 인증정보를 본다. 해당 줄에 `policy.secretAllowMarker`(기본 `harness-secret-scan: allow`)가 있으면 그 줄은 제외한다.

### CI

두 플랫폼 모두 같은 두 단계다.

| job | 명령 | 하는 일 |
|---|---|---|
| `harness-policy` | `node harness/cli.mjs ci` | MR/PR은 정책 전체, 기본 브랜치 push는 비밀정보 스캔. history가 필요해 fetch depth 0 |
| `harness-verify` | `node harness/cli.mjs verify --scope ci` | `scope`에 `ci`가 포함된 검사 |

GitLab은 `.gitlab-ci.yml`, GitHub는 `.github/workflows/harness.yml`이다. GitHub 워크플로는 `pull_request`와 `main` push에서 돌고, `contents: read`, `persist-credentials: false`다.

서버에서 사람이 켜 두는 병합 조건:

- 파이프라인(필수 체크 `harness-policy`, `harness-verify`) 성공
- 승인 1명 이상, CODEOWNERS 승인
- 기본 브랜치 직접 push·강제 push 금지

작업 MD의 `approvals`는 에이전트도 쓸 수 있다. 보호 경로의 실제 승인은 [`CODEOWNERS`](CODEOWNERS)와 플랫폼 규칙이다. CI는 보호 경로가 바뀌면 CODEOWNERS 승인이 필요하다고 경고한다.

### 제품 저장소에 넣기

1. `harness/`, `AGENTS.md`, `harness.config.json`, `CODEOWNERS`, `.gitlab-ci.yml`, `.github/workflows/harness.yml`, `compose.yaml`, `.dockerignore`, `package.json`을 가져온다.
2. `paths.source`, `paths.tests`, `paths.protected`, `paths.dependency`를 그 저장소에 맞게 고친다.
3. `checks`에 lint·테스트·빌드를 넣는다. 느린 빌드와 DB 통합은 `"scope": ["ci"]`로 둔다. 예: [`examples/harness.config.product.json`](examples/harness.config.product.json).
4. `compose.yaml`의 `verify` 이미지를 제품 언어에 맞게 바꾸고 의존성 설치를 검사나 이미지에 넣는다. 비밀값은 CI 변수로만 주입한다.
5. 플랫폼에 위의 병합 조건을 켠다.
6. `npm test`로 하네스 자체 테스트를, `npm run harness -- doctor`로 원격과 토큰을 확인한다.

하네스 자체 테스트는 `node --test`다. 현재 설정의 local·ci 검사는 이 명령을 컨테이너에서 실행한다(`npm run harness -- verify`).
