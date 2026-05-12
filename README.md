# Notion Daily Log Action

GitHub `push` 이벤트의 커밋들을 읽어서, Notion Daily Log 데이터베이스의 해당 날짜 페이지에 자동으로 기록하는 재사용 가능한 GitHub JavaScript Action입니다.

이 액션은 각 커밋의 timestamp를 기준으로 업무일을 계산하고, 같은 업무일에 속한 커밋들을 같은 Notion 페이지의 `AUTO_COMMIT_LOG` 토글 아래에만 append 합니다.

## 기능

- GitHub `push` 이벤트의 `github.event.commits[]` 전체 처리
- 커밋별 timestamp 기준 업무일 계산
- 기본 timezone: `Asia/Seoul`
- 기본 cutoff hour: `5`
- 오전 5시 이전 커밋은 전날 업무로 처리
- Notion DB에서 `날짜` 속성으로 해당 일자 페이지 조회
- 페이지가 없으면 Daily Log 페이지 자동 생성
- `오늘 한 커밋 내용` 섹션 아래 `AUTO_COMMIT_LOG` 토글에만 커밋 추가
- 페이지 내 기존 SHA 검사로 중복 append 방지
- 실제로 새로 추가된 커밋 수만큼 `커밋 수` 속성 증가

## Notion 설정

Daily Log 데이터베이스에 아래 속성이 있어야 합니다.

- Title 속성: `이름`
- Checkbox 속성: `CaseStudy 여부`
- Date 속성: `날짜`
- Number 속성: `커밋 수`

기본값이 다르면 Action input으로 속성명을 바꿀 수 있습니다.

Notion integration 설정도 필요합니다.

1. Notion에서 integration을 생성합니다.
2. integration token을 발급받습니다.
3. Daily Log 데이터베이스 페이지를 해당 integration과 공유합니다.
4. 데이터베이스 ID를 준비합니다.

## 페이지 본문 구조

해당 날짜 페이지가 없으면 액션이 아래 구조로 새 페이지를 만듭니다.

- `# Summary`
- `# Done`
- `# Issues`
- `# Next`
- `# 오늘 한 커밋 내용`
- 그 아래 토글 블록 `AUTO_COMMIT_LOG`

커밋 로그는 항상 `AUTO_COMMIT_LOG` 아래에만 추가됩니다.

기존 페이지를 재사용할 때도 같은 토글을 찾습니다. 토글이 없으면 액션은 실패합니다. 다른 위치에 임의로 쓰지 않도록 한 것입니다.

## 날짜 cutoff 규칙

업무일은 workflow 실행 시각이 아니라 각 commit의 timestamp로 계산합니다.

예시:

- `2026-05-13 03:12 KST` 커밋 -> `2026-05-12` 페이지에 기록
- `2026-05-13 08:40 KST` 커밋 -> `2026-05-13` 페이지에 기록

기본값:

- `timezone`: `Asia/Seoul`
- `cutoff-hour`: `5`

## 중복 방지

workflow 재실행이나 중복 push가 발생해도 같은 commit이 두 번 기록되지 않도록 SHA 기준으로 검사합니다.

- 기존 `AUTO_COMMIT_LOG` 내용에 저장된 SHA 메타데이터를 기준으로 중복 검사
- 같은 SHA가 이미 있으면 skip
- skip된 커밋은 `커밋 수`에 반영하지 않음

## 커밋 기록 형식

각 커밋은 `AUTO_COMMIT_LOG` 토글 아래에 아래 형태로 기록됩니다.

```text
- input: 메뉴 키보드 내비게이션 추가
  Repo: project-a
  Why: ...
  Done: ...
  Remaining: ...
```

동작 방식:

- commit message 첫 줄 -> 제목
- 나머지 줄 -> 본문
- 본문이 있으면 줄바꿈을 최대한 유지해서 문단 단위로 기록
- `Why`, `Done`, `Remaining` 같은 소제목은 별도 파싱 없이 안전하게 텍스트로 추가
- SHA는 화면에 노출하지 않고, 내부 중복 방지용 메타데이터로만 저장

## 입력값

`action.yml`에서 아래 input을 제공합니다.

- `notion-token` (required)
- `notion-database-id` (required)
- `timezone` (default: `Asia/Seoul`)
- `cutoff-hour` (default: `5`)
- `title-property-name` (default: `이름`)
- `date-property-name` (default: `날짜`)
- `commit-count-property-name` (default: `커밋 수`)
- `case-study-property-name` (default: `CaseStudy 여부`)

## GitHub Secrets 설정

사용 레포의 `Settings > Secrets and variables > Actions` 에서 아래 secret을 추가하면 됩니다.

- `NOTION_TOKEN`: Notion integration token
- `NOTION_DATABASE_ID`: Daily Log 데이터베이스 ID

## 예시 Workflow

```yml
name: Notion Daily Log

on:
  push:
    branches:
      - main
      - master
      - develop

jobs:
  sync-commits:
    runs-on: ubuntu-latest
    permissions:
      contents: read

    steps:
      - name: Sync commits to Notion
        uses: <OWNER>/notion-daily-log-action@v1
        with:
          notion-token: ${{ secrets.NOTION_TOKEN }}
          notion-database-id: ${{ secrets.NOTION_DATABASE_ID }}
          timezone: Asia/Seoul
          cutoff-hour: "5"
          title-property-name: 이름
          date-property-name: 날짜
          commit-count-property-name: 커밋 수
          case-study-property-name: CaseStudy 여부
```

## Public / Private 레포에서의 사용

### 1. Action 레포를 public으로 배포하는 경우

다른 레포에서 바로 아래처럼 사용할 수 있습니다.

```yml
uses: <OWNER>/notion-daily-log-action@v1
```

이 경우 일반적인 reusable public action 방식입니다.

### 2. Action 레포가 private인 경우

`uses: <OWNER>/notion-daily-log-action@v1` 를 다른 private 레포에서 쓰려면 GitHub 플랜과 조직 설정에 따라 private action 사용이 허용되어야 합니다.

실무적으로는 아래 중 하나를 권장합니다.

- 이 액션 레포를 public으로 공개
- 같은 organization 내부에서 private action sharing 설정 사용
- 또는 워크플로우 파일 자체에 로직을 직접 포함

재사용성 관점에서는 public action으로 태그 배포하는 방식이 가장 단순합니다.

## 배포 방법

이 레포는 JavaScript Action으로 배포하는 것을 전제로 합니다. GitHub에서 `uses:` 로 바로 실행되려면 `dist/index.js` 같은 빌드 결과물을 레포에 포함해서 태그해야 합니다.

권장 절차:

1. `npm install`
2. `npm run package`
3. `git add .`
4. `git commit -m "Release v1"`
5. `git tag v1`
6. `git push origin main --tags`

메이저 태그를 유지하려면 이후 릴리스 때 `v1` 태그를 최신 커밋으로 갱신하는 전략을 사용할 수 있습니다.

## 로컬 개발

```bash
npm install
npm run typecheck
npm run package
```

## 구현 개요

- `src/index.ts`
  - push payload의 전체 commit 수집
  - commit timestamp 기반 업무일 계산
  - 업무일별 그룹화
  - Notion 페이지 조회 또는 생성
  - `AUTO_COMMIT_LOG` 토글 탐색
  - SHA 중복 방지
  - 새 커밋 append 후 `커밋 수` 증가

- `action.yml`
  - GitHub Action 메타데이터와 inputs 정의

- `package.json`
  - Node 20 기준 의존성 및 빌드 스크립트 정의

- `tsconfig.json`
  - TypeScript 타입체크 설정

## 주의사항

- 기존 Daily Log 페이지에 `AUTO_COMMIT_LOG` 토글이 없으면 액션은 실패합니다.
- `커밋 수`는 페이지에 실제로 새로 추가된 커밋 수만큼만 증가합니다.
- 같은 날짜에 대해 Notion 페이지가 2개 이상 발견되면 충돌로 보고 실패합니다.
