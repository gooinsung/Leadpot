# CODEX-MIGRATION.md — Claude Code 클라우드 → OpenAI Codex 클라우드 이전 (2026-12-11)

> 리드팟 개발 환경을 Claude Code 클라우드(환경 이름 "리드팟 클라우드")에서 **OpenAI Codex 클라우드**(chatgpt.com/codex)로
> 옮기면서 **무엇이 옮겨졌고, Codex 에서 무엇을 설정해야 하고, 무엇이 옮겨지지 않는지** 정리한 문서다.
> Codex 쪽 화면 이름·메뉴 위치는 바뀔 수 있으니, 아래 "설정값"을 기준으로 맞추면 된다.

---

## 1. 한눈에 보기

| 항목 | 어디 있나 | 이전 방법 | 상태 |
|---|---|---|---|
| 코드 전체 · git 히스토리(main 656커밋, 2026-07-23 ~) | GitHub `gooinsung/Leadpot` | Codex 에 GitHub 저장소 연결만 하면 그대로 보임 | ✅ 자동 |
| PR 기록(#1 ~ #81) · 작업 브랜치 62개 | GitHub | 위와 같음 | ✅ 자동 |
| 작업 규칙(옛 `CLAUDE.md`) | 저장소 | **`AGENTS.md` 로 이름 변경**(Codex 는 `AGENTS.md` 를 읽는다). `CLAUDE.md` 는 `@AGENTS.md` 한 줄만 남겨 Claude 에서도 계속 동작 | ✅ 이 커밋 |
| 진행 기록·기획 문서(`docs/PROGRESS.md` 3,900줄, ROADMAP·SPEC·각종 PLAN) | 저장소 | 그대로 | ✅ 자동 |
| Claude 대화 기록(클라우드 세션 67개, 2026-08-20 ~ 12-11) | Anthropic 서버(claude.ai) | **세션별 요약을 [docs/history/](history/README.md) 에 커밋**. 원문은 옮기지 않음(사용자 결정 — 고객 데이터·키가 섞여 있을 수 있음) | ✅ 이 커밋 |
| 개발 환경 설정(인터넷 허용 도메인·셋업 스크립트) | Claude 환경 설정 | 아래 §2 값을 Codex 환경에 **사용자가 직접 입력** | ⏭️ 사용자 |
| 배포(Cloudflare Pages·Workers, Railway) | GitHub Actions · Railway | **바뀌는 것 없음** — 에이전트와 무관하게 `main` 병합 시 자동 배포 | ✅ 그대로 |
| 시크릿(Cloudflare 토큰·Railway Variables 등) | GitHub 시크릿 · Railway · Cloudflare | **바뀌는 것 없음.** Claude 환경에는 시크릿이 하나도 없었다 | ✅ 그대로 |
| 운영 서버 정보(구성·도메인·설정값 이름·값 저장 위치) | 여러 문서에 흩어져 있었음 | **[SERVER-ENV.md](SERVER-ENV.md) 한 장으로 정리**(값은 적지 않음) | ✅ 이 커밋 |
| Claude 전용 연결 기능(MCP 커넥터) | Claude 계정 | 옮길 수 없음 — §4 | ⚠️ 해당 없음 |

---

## 2. Codex 환경 설정값 (사용자가 입력)

### 2-1. 저장소 연결
- ChatGPT 의 Codex 에서 GitHub 를 연결하고 `gooinsung/Leadpot` 에 접근을 허용한다.
- 환경(Environment)을 하나 만들고 저장소로 `gooinsung/Leadpot` 를 고른다. 이름은 예: `leadpot`.

### 2-2. 런타임 버전
- **Node.js 22**(Claude 환경 실측 v22.23.5, 최소 20) · **Java 21**(`backend/build.gradle` toolchain 21).
- Codex 기본 이미지에서 버전을 고를 수 있으면 위 값으로 맞춘다.

### 2-3. 셋업 스크립트 (2026-12-11 Claude 환경에서 그대로 실행해 성공 확인)
```bash
npm ci --no-audit --no-fund
(cd backend && ./gradlew --no-daemon -q testClasses)
```
- 첫 줄: 루트 npm workspaces(`frontend`·`renderer`·`packages/public-ui`) 의존성 설치 — 약 20초.
- 둘째 줄: Gradle·의존성 내려받기 + 백엔드/테스트 컴파일 — 약 1분 15초. 백엔드 테스트는 **H2** 를 써서 Postgres 없이 돈다.
- Claude 환경에는 셋업 스크립트가 없었다(세션마다 에이전트가 직접 설치했다). Codex 에서는 위 스크립트를 넣어두면 매번 설치 시간을 아낀다.

### 2-4. 에이전트 인터넷 접근
Codex 는 셋업 단계 뒤 에이전트 인터넷을 기본으로 막는다. Claude 환경은 "패키지 저장소 + 아래 도메인"만 허용하는 **제한 모드**였다.
같은 수준으로 맞추려면 인터넷 접근을 켜고 허용 도메인에 아래를 넣는다(패키지 저장소용 기본 목록이 있으면 함께 켠다).

| 도메인 | 용도(추정 포함) |
|---|---|
| `api.leadpot.kr` · `app.leadpot.kr` · `img.leadpot.kr` | 리드팟 실서버 확인(배포 확인·공개 API 응답 확인) |
| `businessdaangn.gitbook.io` · `ads-openapi.kr.karrotmarket.com` | 당근 광고 OpenAPI 문서·API(광고 매체 연동, [AD-AUTOMATION-PLAN.md](AD-AUTOMATION-PLAN.md)) |
| `cdn.tailwindcss.com` · `cdn.jsdelivr.net` | 랜딩 HTML 블록 시안 미리보기 |
| `replyalba.com` · `img.imglanding.com` · `nhpartner-ai.com` · `dbsense.kr` | 참고·벤치마크용 외부 랜딩/서비스 조회(용도 기록 없음 — 필요할 때만 추가해도 됨) |
| `services.gradle.org` · `plugins.gradle.org` · `repo1.maven.org` | Gradle 빌드(셋업 단계에서만 필요하면 생략 가능) |
| `github.com` · `registry.npmjs.org` | git·npm |

- 리드팟 공개 랜딩(`{sub}.leadpot.kr`)을 에이전트가 직접 열어봐야 하면 해당 서브도메인을 추가한다(와일드카드가 되면 `*.leadpot.kr`).
- 실서버에 **쓰기 요청(POST 등)** 은 허용하지 않아도 된다 — 과거에도 배포 확인은 GET 응답으로만 했다.

### 2-5. 환경 변수·시크릿
- **넣을 것 없음.** Claude 환경에는 환경 변수·네트워크 시크릿이 하나도 없었다. 운영 시크릿은 Railway Variables·GitHub 시크릿·
  Cloudflare 에만 있고, 에이전트에게 주지 않는 것이 원칙이다([AGENTS.md](../AGENTS.md) §3·§11).

### 2-6. 브라우저 확인(Playwright)
- Claude 환경에는 Chromium + Playwright 가 미리 깔려 있어서, 과거 세션은 가짜 API 로 관리 앱·공개 폼을 띄우고 375px·1280px 화면을
  캡처해 확인했다. **저장소 의존성에는 Playwright 가 없다.**
- Codex 에서 같은 확인을 하려면 셋업 스크립트에 `npx -y playwright@latest install --with-deps chromium` 를 추가한다(브라우저 다운로드
  도메인이 막혀 있으면 실패하므로, 실패하면 이 줄은 빼고 화면 확인은 사용자 실기기로 한다). — 이 줄은 Codex 에서 아직 실행해보지 않았다.

---

## 3. Codex 에서 첫 작업 시작하는 법
1. Codex 에서 `gooinsung/Leadpot` 환경으로 새 작업을 연다.
2. 첫 메시지 예시:
   > AGENTS.md 와 docs/PROGRESS.md 를 읽고, 지금 위치와 다음에 할 일을 요약해줘. 작업은 하지 말고 요약만.
3. 요약이 [PROGRESS.md](PROGRESS.md) "📍 지금 위치"와 맞으면 이전 성공. 이후 작업은 [AGENTS.md](../AGENTS.md) §11 흐름대로
   (브랜치 작업 → 확인 → PROGRESS 갱신 → 사용자 승인 후 PR·`main` 병합 = 배포).

---

## 4. 옮겨지지 않는 것 (알고 있어야 할 것)

| 항목 | 설명 | 대안 |
|---|---|---|
| Claude 대화 원문 | claude.ai 에 계속 남는다(계정 유지 시). 저장소에는 요약만 | 원문이 필요하면 claude.ai 에서 해당 세션을 연다. 세션 ID 는 [history/SESSIONS.md](history/SESSIONS.md) |
| 2026-07-23 ~ 08-19 작업 대화 | 그 기간 세션은 claude.ai 세션 목록에 없다(로컬 PC 의 Claude Code 등에서 한 것으로 보임) | git 커밋·PR·PROGRESS.md 에 기록이 남아 있다 |
| MCP 커넥터 | Claude 계정에 붙어 있던 당근 광고 조회(karrot-ads), Notion, Google Drive, Uplika, Claude Artifacts 등은 Claude 전용 | Codex 에서 필요하면 ChatGPT 쪽 커넥터/설정에서 따로 연결. 리드팟 코드·배포는 이것들에 의존하지 않는다 |
| Claude 스킬(superpowers 등) | 세션 안에서 쓰던 작업 절차 도구. 결과물(설계·계획 문서)은 `docs/superpowers/` 에 남아 있다 | 같은 방식이 필요하면 Codex 에 문서 경로를 알려주면 된다 |
| `.claude/launch.json` | Claude 데스크톱 앱용 로컬 실행 설정(관리 앱 `npm run dev`, 백엔드 `bootRun`). 그대로 둠 | Codex 는 쓰지 않는다. 실행법은 AGENTS.md §5 |
| 예약 작업·세션 간 메시지 | Claude 클라우드 기능 | 해당 없음 |

---

## 5. `main` 에 안 들어간 브랜치 (2026-12-11 기준, GitHub 에 그대로 있음)

GitHub 브랜치 62개 중 아래 16개에 `main` 에 없는 커밋이 있다. 대부분은 PROGRESS 기록 커밋이거나, 같은 기능이 다른 PR 로 이미
들어간 것으로 보인다. **새 기능 커밋(★)은 실제로 `main` 에 반영됐는지 확인이 필요하다** — 다만 이번 이전 작업에서는 손대지 않았다.

| 브랜치 | main 에 없는 커밋 | 마지막 커밋 |
|---|---|---|
| ★ `claude/wizardly-gates-fqkzvf` | 1 | 2026-11-09 feat: 리드폼 입력 유형 '지역 선택(시/도 → 구/시)' 추가 |
| ★ `claude/gracious-rubin-cyiepf` | 1 | 2026-11-12 fix: 랜딩 마지막 CTA 버튼이 화면 바닥에 붙지 않게 하단 여백 추가 |
| ★ `claude/brave-bohr-53zftn` | 1 | 2026-11-05 feat: 차드림 장기렌트 랜딩 HTML 블록 초안 추가(이미지·문구 대기 중이던 시안) |
| ★ `claude/confident-noether-9eu4v9` | 2 | 2026-10-31 feat: 리드 화면에 리드폼·랜딩 태그 검색 추가 |
| ★ `claude/gracious-cray-lzsjtd` | 1 | 2026-10-29 feat: 리드폼·랜딩·요소·동의 문서·광고주 목록에 검색 입력 추가 |
| ★ `claude/stoic-gates-dedp16` | 1 | 2026-09-28 feat: 주소 항목의 우편번호·주소를 따로 저장하고 외부 API 전달에서 골라 보내기 |
| ★ `claude/zealous-sagan-mfzrt5` | 9 | 2026-09-19 style: 게이지바를 큰 숫자에서 더 떼어놓기 |
| ★ `claude/admiring-allen-oqkq79` | 1 | 2026-09-28 fix: 리드폼·랜딩 목록 표가 세로로 찌그러지지 않게 정리 |
| ★ `claude/dazzling-bohr-rbl79c` | 1 | 2026-09-22 fix: Cloudflare Pages 배포를 없어진 pages-action 대신 wrangler 직접 호출로 교체 |
| `claude/zen-edison-lx21wl` | 3 | 2026-09-15 docs: 실제 코드와 어긋난 기존 문서 최신화(당시 만든 AGENTS.md·ARCHITECTURE.md 초안 포함 — 이번 AGENTS.md 와 별개) |
| `claude/affectionate-wozniak-ot5992` | 4 | 2026-10-01 docs: 틱톡 픽셀 조사 기록 재정정 |
| `claude/charming-newton-eb2m6l` | 2 | 2026-09-14 docs: 체크박스 드래그 하이재킹 버그 수정 내용 기록 |
| `claude/funny-cannon-9dwjss` | 2 | 2026-09-23 docs: 복사 기능 백엔드 테스트 통과 기록 |
| `claude/keen-maxwell-us3xyg` | 1 | 2026-11-03 docs: 솔라피 API 키 만료로 알림 끊긴 건 기록 |
| `claude/loving-mccarthy-gcpsjb` | 1 | 2026-10-24 docs: 도메인 전환 배포 완료와 남은 일 기록 |
| `claude/vigilant-lamport-iyxlcz` | 1 | 2026-12-04 docs: 탕감액 계산기 개편 배포 확인 기록 |

확인 방법(Codex 에서): `git log origin/main..origin/<브랜치>` 로 커밋을 보고, 코드에 같은 기능이 있는지 검색한다.

---

## 6. 되돌리기
- `CLAUDE.md` 가 `@AGENTS.md` 를 불러오므로 **Claude Code 로 돌아가도 그대로 동작한다.** 두 에이전트를 같이 써도 된다
  (규칙은 `AGENTS.md` 한 곳만 고친다).
