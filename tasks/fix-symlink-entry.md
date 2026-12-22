---
{
  "id": "fix-symlink-entry",
  "title": "cli 직접 실행 판별에서 심볼릭 링크 해석",
  "status": "approved",
  "mode": "protected",
  "allowedPaths": [
    "harness/cli.mjs",
    "tests/**"
  ],
  "approvals": [
    "protected-path"
  ],
  "declaredBy": "Jinwon Jang",
  "commitType": "fix",
  "testsNotNeeded": "tests/workflow.test.mjs의 기존 테스트 2개가 이 버그로 실패 중이며, 수정 뒤 통과하는 것으로 검증한다."
}
---

# cli 직접 실행 판별에서 심볼릭 링크 해석

## 목표

프로젝트 경로에 심볼릭 링크가 끼어 있어도(macOS의 `/var` → `/private/var` 등) `harness/cli.mjs`가 직접 실행될 때 `main()`이 실행된다. 지금은 `argv[1]`과 `import.meta.url`의 경로가 달라 `main()`이 실행되지 않고 종료 코드 0으로 조용히 끝난다.

## 인수 조건

- [ ] 심볼릭 링크를 거친 경로에서 `new`, `start`, `check`가 실제로 동작한다 — 검증: `tests/workflow.test.mjs`
- [ ] `node --test`가 모두 통과한다 — 검증: `node --test`

## 범위 밖

- `harness/cli.mjs` 외 하네스 코드 변경
