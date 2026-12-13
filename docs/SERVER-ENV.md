# SERVER-ENV.md — 운영 서버 환경 한눈에 보기 (2026-12-13 기준)

> 리드팟 운영 서버가 **어디서 돌고, 어떤 설정값(이름)을 쓰고, 그 값이 어디에 저장돼 있는지** 한 장으로 모은 문서다.
> **값(키·비밀번호)은 여기 적지 않는다** — 값은 각 대시보드에만 있다. 배경·경과는 [AGENTS.md](../AGENTS.md) §2·§3·§6.
> ⚠️ [DEPLOY.md](DEPLOY.md) 본문(§1·부록 A·B)은 Oracle VM 시절 기록이다. 지금 구성은 이 문서와 AGENTS.md 를 본다.
>
> AI 에이전트(Codex·Claude)를 바꿔도 **서버는 아무것도 옮기지 않는다** — 에이전트는 GitHub 코드만 고치고, `main` 병합이 배포를 일으킨다.

---

## 1. 서비스 구성

| 구성 | 플랫폼 | 이름·주소 | 배포 방식 |
|---|---|---|---|
| 관리 앱(React SPA) | Cloudflare Pages | 프로젝트 `leadpot-app` · `app.leadpot.kr` (기본 주소 `leadpot-app.pages.dev`) | `main` 의 `frontend/**`·`packages/public-ui/**` 변경 → GitHub Actions `deploy-frontend-cloudflare.yml` |
| 공개 랜딩(Next.js SSR) | Cloudflare Workers | 워커 `leadpot-renderer` · `{sub}.leadpot.kr/{id}` · 구 `*.lead-pot.com` 302 | `main` 의 `renderer/**`·`packages/public-ui/**` 변경 → `deploy-renderer.yml` |
| 백엔드(Spring Boot, Docker) | Railway(싱가포르) | `api.leadpot.kr` + 구 `api.lead-pot.com` | Railway 가 GitHub `main` 을 직접 보고 자동 배포(저장소 워크플로 아님) |
| DB(PostgreSQL) | Railway Postgres | 백엔드와 같은 프로젝트·리전. 스키마는 Flyway(`backend/src/main/resources/db/migration`) | 백엔드 기동 시 Flyway 자동 적용 |
| 업로드 이미지 | Cloudflare R2 | `img.leadpot.kr` + 구 `img.lead-pot.com`(둘 다 R2 커스텀 도메인) | 백엔드가 S3 호환 API 로 업로드 |
| DNS·SSL | Cloudflare | 존 `leadpot.kr`(가비아 구매, 네임서버만 Cloudflare) · 존 `lead-pot.com`(Cloudflare Registrar, 2027-07-28 만료·자동 갱신) | 대시보드 수동 |
| Workers 라우트 | Cloudflare | `*.leadpot.kr/*`·`*.lead-pot.com/*` → `leadpot-renderer`, `img.*` 는 예외(Worker 없음) | 대시보드 수동 |

---

## 2. 백엔드 설정값 — Railway Variables

`backend/src/main/resources/application.properties` 가 단일 출처다(`${이름:기본값}`). 🔐 = 비밀값(대시보드에만).
기본값이 운영에 맞으면 Railway 에 넣지 않아도 된다.

| 변수 | 용도 | 기본값 / 비고 |
|---|---|---|
| `SPRING_DATASOURCE_URL` · `_USERNAME` · 🔐`_PASSWORD` | Railway Postgres 접속 | Railway 변수 참조로 설정(비번 회전 시 자동 추종, [DB-MIGRATION-RAILWAY.md](DB-MIGRATION-RAILWAY.md)) |
| `APP_DB_KEEPALIVE_MS` · `APP_DB_MIN_IDLE` · `APP_DB_MAX_POOL` · `APP_DB_MAX_LIFETIME_MS` · `APP_DB_CONNECTION_TIMEOUT_MS` | DB 커넥션 풀 | 120000 · 3 · 10 · 1500000 · 10000 |
| `APP_CORS_ALLOWED_ORIGINS` | CORS 허용 오리진(쉼표 구분) | 로컬 `http://localhost:5173` — 운영에는 구 도메인 값 끝에 `https://app.leadpot.kr,https://*.leadpot.kr` 를 덧붙였다(2026-10-24) |
| `APP_PUBLIC_BASE_URL` | 알림 메시지 속 리드 딥링크의 관리 앱 주소 | 기본 `https://app.lead-pot.com`(구 도메인 — 운영 값은 대시보드 확인) |
| 🔐`APP_JWT_SECRET` | JWT 서명 키 | 기본값은 개발용. **운영에서 반드시 설정** |
| `APP_JWT_ACCESS_TTL` · `APP_JWT_REFRESH_TTL` · `APP_JWT_ADVERTISER_ACCESS_TTL` · `APP_JWT_ADVERTISER_REFRESH_TTL` | 토큰 수명(초) | 1800 · 1209600 · 900 · 2592000 |
| `APP_AUTH_SIGNUP_ENABLED` | 공개 회원가입 허용 | false |
| `APP_ADMIN_BOOTSTRAP_EMAIL` | 첫 관리자 지정 이메일 | 빈 값 |
| `APP_ADVERTISER_MAX_FREE` · `_MAX_PRO` · `_INVITE_TTL_HOURS` · `_PASSWORD_RESET_TTL_HOURS` · `_EXPORT_DAILY_MAX` | 광고주 계정 제한 | 0 · 0 · 168 · 48 · 20 |
| `APP_STORAGE_TYPE` | 파일 저장소(`local`/`r2`) | 기본 `local` — 운영은 R2(`img.leadpot.kr`)를 쓰므로 `r2` 로 보임(대시보드 확인) |
| `APP_STORAGE_R2_ENDPOINT` · 🔐`_ACCESS_KEY` · 🔐`_SECRET_KEY` · `_BUCKET` · `_PUBLIC_BASE_URL` | R2 업로드 | 공개 주소는 `https://img.leadpot.kr` |
| `APP_STORAGE_R2_LEGACY_PUBLIC_BASE_URL` | 옛 이미지 주소 → 새 주소로 바꿔 내리기(`LegacyImageUrlFilter`) | 옛 `r2.dev` 주소, `img.lead-pot.com` |
| `APP_UPLOADS_DIR` | `local` 저장 경로 | `./data/uploads` |
| 🔐`GOOGLE_SHEETS_CREDENTIALS` | 구글시트 연동 서비스 계정 JSON | 빈 값이면 연동 꺼짐 |
| 🔐`APP_SMS_SOLAPI_API_KEY` · 🔐`APP_SMS_SOLAPI_API_SECRET` · `APP_SMS_SOLAPI_SENDER_PHONE` · `APP_SMS_SOLAPI_PF_ID` · `APP_SMS_SOLAPI_ATA_TEMPLATE_ID` | 솔라피 문자·알림톡(시스템 발송) | application.properties 에 없고 코드(`SmsService`)가 바로 읽는다. 2026-11-03 키 만료로 알림이 끊긴 적 있음 |
| `APP_AD_AUTOMATION_ENABLED` | 광고 매체 자동화 켜기/끄기 | true — 급히 끌 때 false(리드 접수 영향 없음) |
| 🔐`APP_AD_CREDENTIALS_KEY` | 고객 광고계정 키 암호화(32바이트 base64) | **잃거나 바꾸면 매체 연결 전부 재등록** |
| `APP_AD_KARROT_BASE_URL` | 당근 광고 OpenAPI 주소 | `https://ads-openapi.kr.karrotmarket.com` |
| `APP_WARMUP_ENABLED` | 기동 직후 예열 | true |
| `APP_LEAD_AUTO_APPROVE_ENABLED` · `APP_LEAD_AUTO_APPROVE_CRON` | 리드 자동 승인 스케줄 | true · `0 10 * * * *` |
| `APP_LEAD_REPORT_ENABLED` | 리드 리포트 발송 | true |

---

## 3. 관리 앱·렌더러 설정값

| 변수 | 어디서 넣나 | 값 |
|---|---|---|
| `VITE_API_BASE_URL` · `VITE_APP_BASE_URL` | `deploy-frontend-cloudflare.yml` 의 `env:`(빌드 시점에 번들에 박힘) | `https://api.leadpot.kr` · `https://app.leadpot.kr` |
| `NEXT_PUBLIC_API_BASE_URL` · `NEXT_PUBLIC_APP_BASE_URL` | `deploy-renderer.yml` 의 `env:`(빌드 시점) | `https://api.leadpot.kr` · `https://app.leadpot.kr` |
| `ADMIN_APP_ORIGIN` | 렌더러 런타임(Cloudflare Workers 변수, 없으면 기본값) | 기본 `https://leadpot-app.pages.dev` — `app.` 요청 리버스 프록시 대상(AGENTS.md §6) |

## 4. GitHub 저장소 시크릿
- 🔐`CLOUDFLARE_API_TOKEN`(Workers Scripts:Edit + Cloudflare Pages:Edit + Account Settings:Read) · `CLOUDFLARE_ACCOUNT_ID`
- 정리 대상: `VM_SSH_KEY`·`VM_HOST`·`VM_USER`(Oracle VM 시절, 2026-11-17 이후 안 씀)

## 5. 값이 실제로 저장된 곳
| 무엇 | 어디 |
|---|---|
| 백엔드 변수 전부(§2) | Railway 대시보드 → 리드팟 프로젝트 → 백엔드 서비스 → Variables |
| DB 접속 정보·백업 | Railway 대시보드 → Postgres 서비스 |
| R2 버킷·API 토큰, DNS, Workers 라우트·변수, Pages 설정 | Cloudflare 대시보드 |
| 배포 토큰(§4) | GitHub → 저장소 Settings → Secrets and variables → Actions |
| 고객별 광고 매체 키·외부 연동 설정 | DB(광고 키는 `APP_AD_CREDENTIALS_KEY` 로 암호화) |

## 6. AI 에이전트(Codex) 환경과의 관계
- 에이전트 환경에는 위 비밀값을 **하나도 넣지 않는다**(Claude 환경에도 없었다). 에이전트는 코드·테스트만 하고, 운영 값은 사용자가 대시보드에서 바꾼다.
- 새 설정값이 필요한 기능을 만들면: `application.properties` 에 `${이름:기본값}` 추가 → **이 문서 §2 표에 한 줄 추가** → 사용자에게 Railway 에 넣을 이름·용도를 알린다.
