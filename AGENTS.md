# 에이전트 작업 지침

이 파일은 반드시 지킬 규칙만 담는다. 설정 값은 `harness.config.json`, 상세 설명은 `README.md`에 있다.
작업 판단(분해, 설계, 테스트 작성, 요약)은 에이전트가 스스로 한다.

## 반드시 지킬 것

1. 작업마다 `tasks/<id>.md` 하나, 브랜치 `agent/<id>` 하나, MR/PR 하나를 만든다.
2. 변경은 작업 MD의 `allowedPaths` 안에서만 한다. 범위가 부족하면 멈추고 사람에게 묻는다.
3. `harness.config.json`의 `paths.protected`(하네스·CI·지침·CODEOWNERS)는 `protected` 작업에서만 바꾼다.
   `protected` 작업은 사람이 요청에서 직접 선언한 경우에만 만들고, `declaredBy`와 `status: approved`는 사람이 채운다.
   에이전트가 모드를 제안하고 받은 "응"은 선언이 아니다.
4. 의존성 파일 변경은 작업 MD `approvals`에 `dependency`가 있을 때만 한다.
5. 제품 코드를 바꾸면 테스트를 추가·수정한다. 필요 없으면 `testsNotNeeded`에 사유를 쓴다.
   테스트를 지우거나 skip해서 통과시키지 않는다. 검사 설정을 약하게 바꾸지 않는다.
6. 토큰·비밀번호·키를 코드, 문서, 작업 MD, 명령 인자, 로그에 쓰지 않는다. 채팅에 나오면 폐기를 안내한다.
7. 기본 브랜치에 직접 push·병합하지 않는다. 강제 push하지 않는다. 배포하지 않는다. MR/PR 병합은 사람이 한다.

## 절차

```powershell
npm run harness -- new --id <id> --title "<제목>" --paths "src/x/**,tests/x/**"
npm run harness -- start --task <id>
# 구현과 테스트. 필요하면 관련 테스트만 직접 실행해 빠르게 반복한다.
npm run harness -- check            # 범위·보호 경로·의존성·테스트·비밀정보
npm run harness -- finish           # 로컬 검사 → commit → push → MR/PR 생성·확인
```

- 사용자가 "commit, push, MR은 하지 않는다"고 요청하면 `finish` 대신 `review`에서 멈춘다.
- `finish`가 기본 브랜치가 앞서 있다고 하면 `sync`를 실행하고 충돌은 직접 해결한다.
- `FAIL`이 나면 원인을 고친다. 정책을 피하려고 작업 MD 범위를 넓히거나 설정을 바꾸지 않는다.
- `pushed-unconfirmed`이면 MR/PR이 확인되지 않은 것이다. 완료로 보고하지 말고 사용자에게 알린다.
