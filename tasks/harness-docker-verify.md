---
{
  "id": "harness-docker-verify",
  "title": "harness docker verify",
  "status": "approved",
  "mode": "protected",
  "allowedPaths": [
    "harness.config.json",
    ".github/**",
    ".gitlab-ci.yml",
    "Dockerfile",
    "compose.yaml",
    ".dockerignore",
    "README.md",
    "examples/**"
  ],
  "approvals": [
    "protected-path"
  ],
  "declaredBy": "Jinwon Jang",
  "commitType": "chore"
}
---

# harness docker verify

## 목표

하네스 검사를 Docker 컨테이너에서 실행해 호스트 환경에 좌우되지 않게 한다.

## 인수 조건

- [ ] `verify`가 버전을 고정한 Node 컨테이너에서 `node --test`를 실행한다(저장소는 읽기 전용, 네트워크 차단) — 검증: `npm run harness -- verify`
- [ ] GitHub Actions와 GitLab CI의 verify job이 컨테이너에서 같은 검사를 실행한다 — 검증: PR CI(GitHub), 설정 검토(GitLab)
- [ ] Docker 파일이 보호 경로다 — 검증: `npm run harness -- check`
- [ ] README와 제품용 설정 예시에 Docker 검증 방법이 있다

## 범위 밖

- `harness/*.mjs` 코드 변경
