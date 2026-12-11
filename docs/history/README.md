# docs/history — 과거 AI 작업 대화 기록 (Claude Code 시절)

> 2026-12-11 개발 환경을 Claude Code 클라우드에서 OpenAI Codex 클라우드로 옮기면서([CODEX-MIGRATION.md](../CODEX-MIGRATION.md)),
> Anthropic 서버(claude.ai)에만 있던 **대화 기록을 요약해서** 여기에 남긴다. 대화 원문은 옮기지 않는다
> (사용자 결정 — 원문에는 고객 리드 데이터·키 값이 섞여 있을 수 있어 git 에 올리지 않는다).

## 어디를 보면 되나
| 알고 싶은 것 | 볼 곳 |
|---|---|
| 지금 어디까지 왔고 다음에 뭘 하나 | [../PROGRESS.md](../PROGRESS.md) "📍 지금 위치" |
| 어떤 세션에서 무엇을 했나(전체 67개 목록) | [SESSIONS.md](SESSIONS.md) |
| 멈춘 채 끝난 결정·대기 중인 일 | [SESSIONS.md](SESSIONS.md) 맨 아래 "남은 결정" |
| 왜 그렇게 설계했나 | [../../AGENTS.md](../../AGENTS.md) §3·§6·§9, 각 `docs/*-PLAN.md`, PR 설명 |
| 코드가 언제 어떻게 바뀌었나 | `git log` (main 656커밋, 2026-07-23 ~), GitHub PR #1 ~ #81 |

## 기록 원칙 (Codex 이후)
- 새 기록은 여기가 아니라 **[../PROGRESS.md](../PROGRESS.md)** 에 남긴다(AGENTS.md §7 진행 기록 규칙). 이 폴더는 이전 시점의 스냅샷이다.
