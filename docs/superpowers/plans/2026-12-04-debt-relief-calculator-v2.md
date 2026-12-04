# 탕감액 계산기 개편(v2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 개인회생 탕감액 계산기를 "질문 6개 → 진단 중 2초 → 결과(대상/불가) + 연락처 → 접수" 흐름으로 바꾸고, 자격 판정·금액 입력칸·빌더 재생성 버튼을 추가한다.

**Architecture:** 계산(순수 함수)·자격 판정(순수 함수)·계산기 정의(문구/저장 형태)는 `packages/public-ui/src/lib/calculators/debtRelief/` 에, 입력 수집·금액 포맷 같은 화면 무관 로직은 `packages/public-ui/src/lib/calculators/` 의 새 파일에 두어 vitest 로 고정한다. 화면은 `PublicFormView.tsx` 의 `StepFlow` 가 계산기 정의의 새 옵션 `resultBeforeContact` 를 보고 분기한다(정책자금 계산기는 영향 없음). 빌더는 계산기 질문 재생성 로직을 `frontend/src/lib/calcSteps.ts` 로 빼서 테스트한다.

**Tech Stack:** React 19 + TypeScript, vitest 3, npm workspaces(`frontend`·`renderer`·`packages/public-ui`), Playwright(검증용, 설치돼 있음 — `require('playwright')`).

**Spec:** `docs/superpowers/specs/2026-12-04-debt-relief-calculator-v2-design.md`

## Global Constraints

- UI·주석·커밋 메시지는 한국어, 식별자는 영어. Conventional Commits(`feat:`/`fix:`/`test:`/`docs:`). 커밋 끝에 저장소 규칙의 Co-Authored-By/Claude-Session 줄.
- 공개 화면은 모바일 퍼스트: 375px 에서 확인, 입력칸 글자 16px 이상, 풀폭, 큰 탭 타깃.
- 계산기 결과 항목명 기존 5개(`예상 탕감액`·`예상 탕감률`·`예상 월 변제금`·`월 가용소득`·`변제 대상 채무`)는 **이름을 바꾸지 않는다.** 뒤에 `진단 결과`·`불가 사유` 를 추가한다.
- 계산기 정의의 `key: "debtRelief"` 는 바꾸지 않는다(저장된 폼이 이 키로 찾는다).
- `policyFund` 계산기 흐름(질문 → 매칭중 로딩 → 연락처 → 완료)은 바뀌면 안 된다.
- 고정 면책 문구(`disclaimer`)는 결과 화면에 항상 노출한다.
- 결과 문구(스펙 §5, 그대로 쓴다):
  - 대상 제목 `개인회생 탕감 대상입니다` / 큰 숫자 라벨 `나의 예상 탕감률은?`
  - 금액 아래 `※ 입력하신 정보로 계산한 예상치로, 정확하지 않을 수 있어요. 상담을 통해 정확한 내용을 확인하세요.`
  - 대상 유도 `상담을 통해 감면액이 달라질 수 있어요. 지금 바로 상담 신청하세요!`
  - 대상 연락처 안내 `추가로 생활 여건·채무 사정 정보가 있으면 최종 확인이 가능해요. 이름과 연락처를 남겨주세요.`
  - 대상 버튼 `지금 바로 무료 상담 신청`
  - 불가 제목 `개인회생 신청 대상이 아니에요` / 불가 연락처 안내 `더 자세한 상담을 원하시면 연락처를 남겨주세요.` / 불가 버튼 `상담 신청하기`
  - 진단 중 로딩 제목 `2026년 최신 데이터로 진단 중이에요`(연도는 `LATEST_YEAR`), 2000ms
- 불가 조건 문구(스펙 §4, 그대로):
  - `총 채무가 2,000만원 미만이면 신청이 불가해요`
  - `아르바이트·일용직·직장·사업 등 고정 수입이 있어야 신청할 수 있어요`
  - `재산이 빚보다 많은 경우 신청이 불가해요`
  - `담보대출과 세금 체납만 있는 경우 신청이 불가해요`
  - `최근 5년 안에 면책받은 이력이 있으면 신청이 불가해요`
  - `채무가 10억원을 넘으면 개인회생 신청이 불가해요`

## Review Focus

1. **광고 중인 폼 33(옛 질문 4개, 재산이 선택지 값 0/1000/3000/5000/8000)** 이 배포 직후 열렸을 때 — 깨지지 않고 새 결과 화면이 나오며, 없는 답(직업·담보 구성·면책)은 판정에서 건너뛴다. → Task 3 `run() 옛 폼 답변 호환` 테스트.
2. **재산 0 입력** — "0"이 빈칸으로 취급돼 제출이 막히거나 `재산 미입력` 경고가 붙으면 안 된다. → Task 4 `collectCalcInputs: 재산 0 은 "0" 으로 담긴다` 테스트 + Task 3 `재산 0 이면 ASSETS_ASSUMED_ZERO 경고 없음`.
3. **금액칸에 콤마·원 단위 숫자 붙여넣기("50,000,000")** — 콤마는 제거되고 숫자만 저장. 12자리 초과는 잘린다. → Task 4 `parseMoneyDigits` 테스트.
4. **무직 선택 후 다른 직업으로 바꿈** — 소득칸이 다시 나타나고 이전에 쓴 소득이 유지되며, 무직이면 소득 없이도 다음으로 넘어간다. → Task 4 `jobIncomeError` 테스트.
5. **결과 화면에서 "이전"으로 돌아가 답을 바꾼 뒤 다시 결과로** — 결과·불가 사유가 새 답으로 다시 계산되고, 로딩은 다시 안 뜬다. → Task 5 Playwright 시나리오 ⑤.

---

### Task 1: 자격 판정(불가 조건) 순수 함수

**Files:**
- Create: `packages/public-ui/src/lib/calculators/debtRelief/eligibility.ts`
- Test: `packages/public-ui/src/lib/calculators/debtRelief/eligibility.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type DisqualifyCode = "DEBT_UNDER_MIN" | "NO_INCOME" | "ASSETS_EXCEED_DEBT" | "SECURED_ONLY" | "RECENT_DISCHARGE" | "DEBT_OVER_LIMIT";
  export type Job = "employee" | "business" | "freelancer" | "parttime" | "none";
  export type DebtMix = "secured_only" | "mixed" | "unsecured_only";
  export interface ScreeningInput {
    totalDebt: number;        // 원
    monthlyIncome: number;    // 원
    assets?: number;          // 원. undefined = 묻지 않음(판정 건너뜀)
    job?: Job;                // undefined = 묻지 않음
    debtMix?: DebtMix;        // undefined = 묻지 않음
    recentDischarge?: boolean;// undefined = 묻지 않음
  }
  export const MIN_DEBT_WON = 20_000_000;
  export function screenDebtRelief(input: ScreeningInput): DisqualifyCode[]; // 아래 순서로, 걸린 것 전부
  export const DISQUALIFY_TEXT: Record<DisqualifyCode, string>;   // Global Constraints 의 불가 조건 문구
  export const DISQUALIFY_SHORT: Record<DisqualifyCode, string>;  // 리드 저장용 짧은 라벨
  ```
  `DISQUALIFY_SHORT` 값: `채무 2천만원 미만`, `고정 수입 없음`, `재산이 채무 이상`, `담보·체납만 있음`, `5년 내 면책 이력`, `채무 10억원 초과`.

- [ ] **Step 1: 실패하는 테스트 작성** — `eligibility.test.ts`
  - `통과: 채무 5천만·소득 250만·재산 1천만·직장인·섞여 있음·면책 없음 → []`
  - `채무 19,999,999원 → ["DEBT_UNDER_MIN"]`, `채무 20,000,000원 → []`
  - `job "none" → ["NO_INCOME"]`, `job 없음·소득 0 → ["NO_INCOME"]`
  - `재산 = 채무 → ["ASSETS_EXCEED_DEBT"]`, `재산 = 채무 − 1 → []`, `assets undefined → 재산 판정 안 함`
  - `debtMix "secured_only" → ["SECURED_ONLY"]`, `"mixed"`·`"unsecured_only"` → []
  - `recentDischarge true → ["RECENT_DISCHARGE"]`
  - `채무 1,000,000,001원 → ["DEBT_OVER_LIMIT"]`, `채무 1,000,000,000원 → []`
  - `여러 개 동시: 채무 1천만·무직·면책 있음 → ["DEBT_UNDER_MIN","NO_INCOME","RECENT_DISCHARGE"]`(순서 고정: DEBT_UNDER_MIN, DEBT_OVER_LIMIT, NO_INCOME, ASSETS_EXCEED_DEBT, SECURED_ONLY, RECENT_DISCHARGE)
  - `DISQUALIFY_TEXT.DEBT_UNDER_MIN === "총 채무가 2,000만원 미만이면 신청이 불가해요"`(나머지도 Global Constraints 문구와 일치)

- [ ] **Step 2: 실패 확인** — `cd packages/public-ui && npx vitest run src/lib/calculators/debtRelief/eligibility.test.ts` → FAIL(모듈 없음)
- [ ] **Step 3: `screenDebtRelief` 구현** — 위 순서대로 조건을 확인해 배열에 담는다. 소득 0 판정은 `job === "none" || monthlyIncome <= 0`.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: 탕감액 계산기 자격 판정(불가 조건 6종) 추가`

### Task 2: 계산식에서 생계급여 하한(32%) 제거

**Files:**
- Modify: `packages/public-ui/src/lib/calculators/debtRelief/index.ts` (생계비 축소 분기 ~250-280행, `IneligibleReason` JSDoc)
- Modify: `packages/public-ui/src/lib/calculators/debtRelief/standards.ts` (`survivalRate` 필드·값 삭제, 출처 문구에서 "하한 32%" 삭제)
- Test: `packages/public-ui/src/lib/calculators/debtRelief/index.test.ts`

**Interfaces:**
- Produces: `calcDebtRelief(input: DebtReliefInput): DebtReliefResult` 시그니처 불변. 의미 변경: `INSUFFICIENT_INCOME` 은 이제 **월 소득 < 매달 갚아야 할 최소액(⌈하한 ÷ 60⌉)** 일 때만 나온다.

- [ ] **Step 1: 테스트 수정·추가** — `index.test.ts`
  - 새 테스트 `4억·월 200만·부양 2명·재산 3천만 → eligible true, reliefAmount 370_000_000, reliefRate 92.5, monthlyRepayment 500_000, repaymentMonths 60, assumptions 에 "LIVING_COST_REDUCED" 포함`
  - 새 테스트 `월 소득 40만·채무 1억·재산 3천만(월 50만 필요) → eligible false, ineligibleReason "INSUFFICIENT_INCOME"`
  - 32% 하한 때문에 불가를 기대하던 기존 테스트는 위 의미에 맞게 기대값을 고친다(손계산 주석 갱신).
- [ ] **Step 2: 실패 확인** — `npx vitest run src/lib/calculators/debtRelief/index.test.ts` → 4억 테스트 FAIL(현재 eligible false)
- [ ] **Step 3: 구현** — 축소 분기에서 `survivalFloor` 비교를 `requiredMonthly > monthlyIncome` 비교로 바꾼다. 나머지(60개월·`LIVING_COST_REDUCED`·`PERIOD_EXTENDED`)는 그대로.
- [ ] **Step 4: 통과 확인** — `npx vitest run src/lib/calculators/debtRelief` → PASS(정의 테스트가 깨지면 Task 3 에서 고칠 것만 남았는지 확인하고, 계산 관련 실패는 여기서 해결)
- [ ] **Step 5: 커밋** — `fix: 탕감액 계산에서 생계급여 하한 규칙 제거(소득만 되면 생계비 축소안으로 계산)`

### Task 3: 계산기 규격 확장 + 탕감액 계산기 정의 개편

**Files:**
- Modify: `packages/public-ui/src/lib/calculators/types.ts`
- Modify: `packages/public-ui/src/lib/calculators/debtRelief/definition.ts`
- Test: `packages/public-ui/src/lib/calculators/debtRelief/definition.test.ts`

**Interfaces:**
- Consumes: Task 1 `screenDebtRelief`, `DISQUALIFY_TEXT`, `DISQUALIFY_SHORT`, `Job`, `DebtMix`; Task 2 `calcDebtRelief`.
- Produces (types.ts 추가분):
  ```ts
  // CalcInputSpec
  answerType: "number" | "single" | "job_income";
  /** job_income 전용: 고른 칩의 value 가 이 키로 계산 입력에 담긴다(금액은 key 로). */
  choiceKey?: string;
  // (unit 은 기존 필드 그대로 — 이제 블록 content.unit 에도 저장된다: Task 6)

  // CalcView
  /** 결과 맨 위 제목. 예: "개인회생 탕감 대상입니다" */
  title?: string;
  /** 불가일 때 걸린 조건 문구들 */
  reasons?: string[];
  /** 금액 바로 아래 주의 한 줄 */
  caution?: string;
  /** 결과 아래 연락처 유도(resultBeforeContact 계산기 전용) */
  cta?: { lead: string; contactPrompt: string; submitLabel: string };

  // CalculatorDef
  /** true 면 질문 → (preGateLoading) → 결과+연락처 한 화면 → 접수 → 완료화면+followUp. gate 는 쓰지 않는다. */
  resultBeforeContact?: boolean;
  preGateLoading?: { title: string; desc: string; durationMs?: number }; // 기본 3000
  ```
- Produces (definition.ts):
  - `inputs` 6개, 이 순서·키:
    1. `totalDebt` number, unit `만원`, question `주택담보대출을 제외한 총 채무는 얼마인가요?`, description `카드·신용대출·연체금 등을 합한 금액이에요. 주택담보대출은 빼고 입력해주세요.`, placeholder `예: 5000`
    2. `monthlyIncome` job_income, unit `만원`, choiceKey `job`, question `직업과 월 소득을 알려주세요`, description `아르바이트·일용직·직장·사업 등 고정 수입이 있기만 하면 가능해요. 세금을 뺀 본인 소득만 입력해주세요.`, placeholder `예: 250`, options: 직장인/`employee`, 자영업·사업자/`business`, 프리랜서/`freelancer`, 아르바이트·일용직/`parttime`, 무직/`none`
    3. `dependents` single — 기존 그대로
    4. `assets` number, unit `만원`, question `보유하신 재산은 얼마인가요?`, description `부동산·차량·전월세 보증금·예금·보험 해지환급금 합계예요. 대략적인 금액도 괜찮아요. 없으면 0을 입력해주세요.`, placeholder `예: 1000 (없으면 0)`
    5. `debtMix` single, question `담보대출이나 밀린 세금이 있으세요?`, options `담보대출·세금 체납만 있어요`/`secured_only`, `일반 채무와 섞여 있어요`/`mixed`, `일반 채무만 있어요`/`unsecured_only`
    6. `recentDischarge` single, question `최근 5년 안에 법원에서 면책받은 적이 있으세요?`, description `개인회생을 끝까지 마친 경우예요. 진행 중이거나 중간에 멈췄다면 '없어요'를 눌러주세요.`, options `있어요`/`yes`, `없어요`/`no`
  - `resultBeforeContact: true`, `preGateLoading: { title: \`${LATEST_YEAR}년 최신 데이터로 진단 중이에요\`, desc: "입력하신 정보로 개인회생 가능 여부와 탕감액을 계산하고 있어요", durationMs: 2000 }`
  - `outputLabels`: 기존 5개 + `진단 결과`, `불가 사유`
  - `sampleInput`: `{ totalDebt: "8000", monthlyIncome: "450", job: "employee", dependents: "2", assets: "1000", debtMix: "mixed", recentDischarge: "no" }`
  - `run(raw)` 결과 세 갈래:
    - **불가**(screen 결과 비어 있지 않음): `ok:false`, `title` 불가 제목, `reasons` = `DISQUALIFY_TEXT`들, `cta` 불가 문구, data 기존 5개 = `대상 아님`, `진단 결과` = `대상 아님`, `불가 사유` = `DISQUALIFY_SHORT` 를 `, ` 로.
    - **상담 필요**(screen 통과 + calc `INSUFFICIENT_INCOME` 또는 기타 calc 불가): `ok:false`, `title` 대상 제목, `notice` = `소득에 비해 매달 갚아야 할 최소 금액이 커서, 정확한 탕감액은 상담으로 확인이 필요해요.`, `cta` 대상 문구, data 기존 5개 = `상담 필요`, `진단 결과` = `상담 필요`, `불가 사유` = ``.
    - **대상**: `ok:true`, `title` 대상 제목, `headlineLabel` `나의 예상 탕감률은?`, headline/Sub/Note·breakdown 기존 그대로, `caution` Global Constraints 문구, `cta` 대상 문구, data 기존 5개 그대로 + `진단 결과` = `대상`, `불가 사유` = ``.
  - 재산이 0보다 크면 warnings 맨 앞에 `전월세 보증금 등 일부 재산은 갚을 금액 계산에서 빠질 수 있어, 상담 시 탕감액이 더 늘어날 수 있어요.` 추가.
  - `NOTICE`·`NOTICE_ASSETS_HEAVY`(파산·재산 정리 안내)는 삭제한다 — 더 이상 화면에 나오지 않는다.
  - `run` 의 원시값 해석: `job`·`debtMix` 는 허용값 외엔 undefined, `recentDischarge` 는 `"yes"`→true, `"no"`→false, 그 외 undefined. 재산은 키가 없으면 undefined, `"0"` 이면 0. 옛 폼 재산 선택지 값(`"3000"` 등)은 만원 금액으로 그대로 읽힌다.
  - `gate` 는 타입상 필수라 남겨두되, 이 계산기에서는 화면에 안 쓰인다는 주석을 단다.

- [ ] **Step 1: `definition.test.ts` 를 새 동작으로 고쳐 쓴다** — 테스트:
  - `inputs 키 순서 = totalDebt, monthlyIncome, dependents, assets, debtMix, recentDischarge`
  - `outputLabels 와 toAnswers(run(sampleInput)) 의 label 목록이 같다`
  - `대상: 4억·월200·job employee·부양2·재산3000·mixed·no → ok true, title "개인회생 탕감 대상입니다", headlineLabel "나의 예상 탕감률은?", headline "92.5%", data["진단 결과"] "대상", caution 문구 일치, cta.submitLabel "지금 바로 무료 상담 신청"`
  - `불가: 면책 yes + 채무 1500 → ok false, reasons 두 문구(DEBT_UNDER_MIN, RECENT_DISCHARGE 순), data["불가 사유"] "채무 2천만원 미만, 5년 내 면책 이력", data["예상 탕감액"] "대상 아님", cta.submitLabel "상담 신청하기"`
  - `상담 필요: 채무 1억·월 40·재산 3000·나머지 통과 → ok false, title 대상 제목, notice 문구 일치, data["진단 결과"] "상담 필요"`
  - `옛 폼 답변 호환: { totalDebt:"5000", monthlyIncome:"250", dependents:"2", assets:"1000" } → ok true, reasons 없음`
  - `재산 0 이면 ASSETS_ASSUMED_ZERO 경고 없음 · 보증금 경고도 없음`, `재산 1000 이면 보증금 경고가 warnings[0]`
  - `debtRelief.resultBeforeContact true, preGateLoading.durationMs 2000` / `policyFund.resultBeforeContact 는 falsy`
- [ ] **Step 2: 실패 확인** — `npx vitest run src/lib/calculators` → FAIL
- [ ] **Step 3: types.ts·definition.ts 구현** (위 Interfaces 대로)
- [ ] **Step 4: 통과 확인** — `npx vitest run` (public-ui 전체) → PASS. `npx tsc --noEmit -p .` 가 있으면 함께(없으면 Task 5 의 frontend 빌드에서 타입 확인).
- [ ] **Step 5: 커밋** — `feat: 탕감액 계산기 질문 6개·결과 우선 흐름 정의`

### Task 4: 입력 수집·금액 입력 헬퍼 (화면 무관 로직)

**Files:**
- Create: `packages/public-ui/src/lib/calculators/stepInputs.ts`
- Test: `packages/public-ui/src/lib/calculators/stepInputs.test.ts`
- Modify: `packages/public-ui/src/components/PublicFormView.tsx` (기존 `collectCalcInputs` 를 이 파일 것으로 교체)
- Modify: `packages/public-ui/src/lib/fieldTypes.ts` (`isCardAnswerType` 은 그대로 — `job_income` 은 카드형이 아님을 테스트로 고정)

**Interfaces:**
- Produces:
  ```ts
  /** 숫자만 남기고 최대 12자리. "50,000,000" → "50000000" */
  export function parseMoneyDigits(input: string): string;
  /** 표시용 콤마. "12300" → "12,300", "" → "" */
  export function formatMoneyDigits(digits: string): string;
  /** 칸 아래 한글 금액. unit "만원": "5000" → "5,000만원", "12300" → "1억 2,300만원", "0" → "0원", "" → "". 그 외 unit 은 "" */
  export function moneyPreview(digits: string, unit: string | undefined): string;
  /** job_income 단계 값. 무직이면 소득 불필요. 에러 문구 또는 null */
  export function jobIncomeError(jobValue: string | undefined, incomeDigits: string, required: boolean): string | null;
  /** job_income 답변 저장값. ("직장인","250") → "직장인 · 월 250만원", ("무직", _) → "무직" */
  export function jobIncomeAnswer(jobLabel: string, jobValue: string, incomeDigits: string, unit: string | undefined): string;
  /** 기존 PublicFormView 의 collectCalcInputs 를 옮기고 job_income 처리 추가 */
  export function collectCalcInputs(choiceBlocks: FormBlock[], values: Record<string, string>, choices: Record<number, number[]>): Record<string, string>;
  ```
  - job_income 블록: `content.calcInput`(예 `monthlyIncome`)에 금액, `content.calcChoiceInput`(예 `job`)에 고른 칩의 `value`. 무직(`value === "none"`)이면 금액 키에 `"0"`.
  - 에러 문구: 직업 미선택 `직업을 선택해주세요.`, 소득 미입력 `월 소득을 입력해주세요.`
- [ ] **Step 1: 실패하는 테스트** — 각 함수 위 예시 그대로 + `parseMoneyDigits("1234567890123") === "123456789012"`, `jobIncomeError("none","",true) === null`, `jobIncomeError("employee","",true) === "월 소득을 입력해주세요."`, `jobIncomeError(undefined,"250",true) === "직업을 선택해주세요."`, `collectCalcInputs: 재산 0 은 "0" 으로 담긴다`, `collectCalcInputs: job_income → { monthlyIncome:"250", job:"employee" }`, `collectCalcInputs: 무직 → { monthlyIncome:"0", job:"none" }`, `isCardAnswerType("job_income") === false`
- [ ] **Step 2: 실패 확인** — `npx vitest run src/lib/calculators/stepInputs.test.ts` → FAIL
- [ ] **Step 3: 구현 + PublicFormView 가 새 `collectCalcInputs` 를 import** (동작 동일, 기존 함수 삭제)
- [ ] **Step 4: 통과 확인** — `npx vitest run` → PASS
- [ ] **Step 5: 커밋** — `feat: 계산기 금액 입력·직업+소득 단계 헬퍼`

### Task 5: 공개 폼 화면 — 금액칸·직업+소득 단계·결과+연락처 화면

**Files:**
- Create: `packages/public-ui/src/components/formRenderers/MoneyInput.tsx`
- Modify: `packages/public-ui/src/components/PublicFormView.tsx` (`StepFlow`, `onSubmit`, 완료 분기, `buildAnswers`, `validateAll`, `goNext`)
- Modify: `packages/public-ui/src/components/formRenderers/CalcResultView.tsx` (title·reasons·caution 표시)
- Modify: `packages/public-ui/src/styles/features/calculator.css`

**Interfaces:**
- Consumes: Task 3 `CalcView.title/reasons/caution/cta`, `CalculatorDef.resultBeforeContact`, `preGateLoading.durationMs`; Task 4 헬퍼 전부.
- Produces: `MoneyInput({ value, onChange, unit, placeholder, accent, id }: { value: string; onChange(digits: string): void; unit?: string; placeholder?: string; accent: string; id: string })` — `value`/`onChange` 는 숫자만(콤마 없음).

동작(스펙 §5·§7):
- CHOICE `answerType === "number"` 이고 `content.unit` 이 있으면 `LiveField` 대신 `MoneyInput`: `type="text"`, `inputMode="numeric"`, 글자 18px 이상, 오른쪽 안쪽에 단위(입력 글자 이상 크기, 굵게, 진한 색), 아래 `moneyPreview` 한 줄. `content.unit` 이 없는 숫자 단계는 기존 그대로.
- `job_income` 단계: 위에 직업 칩(가로 줄바꿈, 단일 선택 — **자동 다음 단계 없음**), 아래 `MoneyInput`(무직이면 숨김). 칩 선택은 `choices[step]`, 금액은 `values[s{step}]`. `goNext`·`validateAll` 은 `jobIncomeError` 사용. `buildAnswers` 는 `jobIncomeAnswer`.
- `resultBeforeContact` 계산기의 마지막 단계: `CalcGateView` 대신 `CalcResultView`(title·큰 숫자·caution·reasons·notice·warnings·근거·disclaimer) → `cta.lead`(대상일 때만, 강조) → `cta.contactPrompt` → 연락처·동의 → 제출 버튼 라벨 `cta.submitLabel`. 마케터의 `contactMessage`·`contactDescription`·제출 버튼 문구는 이 모드에서 쓰지 않는다.
- 로딩: `preGateLoading.durationMs ?? 3000`. 한 번만 보여주는 기존 규칙 유지.
- 제출 후: `resultBeforeContact` 면 3초 공개 로딩·결과 재표시 없이 `CompletionView`(폼 완료 화면 설정) + 그 아래 `CalcFollowUp(calculator.followUp)`. 리다이렉트 설정이면 기존처럼 이동.
- 그 외 계산기(`policyFund`)·일반 스텝형·기본형 동작은 그대로.

- [ ] **Step 1: 구현** (위 동작)
- [ ] **Step 2: 타입·빌드 확인** — 저장소 루트에서 `npm install`(최초 1회) 후 `cd frontend && npm run build` → 에러 없음. `cd packages/public-ui && npx vitest run` → PASS
- [ ] **Step 3: 모바일 실제 렌더 확인(Playwright)** — `cd frontend && VITE_API_BASE_URL=https://api.leadpot.kr npx vite --port 5173` 를 백그라운드로 띄우고, 스크래치 스크립트로 375×812 에서 `http://localhost:5173/f/999` 를 연다. `**/api/public/forms/999` 는 Task 3 정의로 만든 **가짜 폼 JSON**(STEP, CHOICE 6개에 calcInput/unit/calcChoiceInput/answerType, CALC 블록, FIELD 이름·연락처, 동의 1개)으로 응답, `POST /api/public/leads` 는 `{"id":0,"ok":true}`, 그 외 api.leadpot.kr POST 와 외부 호스트는 abort. 시나리오:
  ① 대상: 4억·직장인 200·2명·3000·섞여 있음·없어요 → 진단 중 화면(약 2초) → "개인회생 탕감 대상입니다", "92.5%", "3억 7,000만원", caution·cta 문구 보임, 버튼 "지금 바로 무료 상담 신청"
  ② 불가: 1500·직장인 200·0명·0·담보·체납만·있어요 → 불가 제목 + 사유 3줄(2천만 미만·담보·체납만·면책), 버튼 "상담 신청하기"
  ③ 무직 선택 시 소득칸 숨김, 직장인으로 바꾸면 다시 보임
  ④ 금액칸 오른쪽 "만원" 크게 보임, `50000` 입력 시 "50,000" 표시 + 아래 "5억원"
  ⑤ 결과에서 "이전" → 면책 "있어요"로 변경 → 결과가 불가로 바뀌고 로딩은 다시 안 뜸
  ⑥ 이름·연락처 입력 후 제출 → 완료 화면 + 후속 안내
  각 화면 스크린샷을 스크래치 폴더에 남기고 직접 열어 확인한다.
- [ ] **Step 4: 정책자금 회귀 확인** — 같은 방식으로 `policyFund` 가짜 폼(질문 1개 + CALC policyFund) → 매칭 로딩 → 기존 연락처 화면(마케터 안내 문구 사용) → 제출 → 완료.
- [ ] **Step 5: 커밋** — `feat: 탕감액 계산기 결과 우선 화면·금액 입력칸·직업+소득 단계`

### Task 6: 빌더 — 단위·직업 칩 저장, "계산기 질문 최신으로 다시 만들기"

**Files:**
- Create: `frontend/src/lib/calcSteps.ts`
- Test: `frontend/src/lib/calcSteps.test.ts`
- Modify: `frontend/src/pages/FormEditPage.tsx` (`StepData` 타입, `stepsFromCalculator` 이동, 로드 ~520-535행, 저장 ~700-725행, 계산기 선택 UI 근처 버튼, 연락처 안내·제출 문구 입력칸 안내)

**Interfaces:**
- Consumes: Task 3 `CalcInputSpec.answerType "job_income"`, `choiceKey`, `unit`; `CalculatorDef.resultBeforeContact`.
- Produces:
  ```ts
  export interface CalcStepSeed { question: string; description: string; answerType: string; placeholder: string; required: boolean;
    options: { label: string; desc: string; value?: string }[]; defaultIndex: null; calcInput: string; calcChoiceInput?: string; unit?: string; varKey?: string | null; }
  /** 계산기 정의 → 질문 단계 */
  export function stepsFromCalculator(def: CalculatorDef): CalcStepSeed[];
  /** 다시 만들기: 정의대로 새로 만들되, 같은 calcInput 을 가진 기존 단계의 varKey 는 이어받는다(메시지 템플릿 보호) */
  export function regenerateCalcSteps(def: CalculatorDef, prev: { calcInput?: string | null; varKey?: string | null }[]): CalcStepSeed[];
  ```
- 저장: CHOICE `content` 에 `unit`·`calcChoiceInput` 추가(계산기 단계만). 로드 시 되읽는다. `job_income` 은 `options` 를 저장한다(`OPTION_ANSWER_TYPES` 에 포함되도록 하거나 계산기 단계면 옵션 보존).
- 버튼: 계산기(`!freeSteps`)를 고른 폼의 질문 편집 영역 위 `계산기 질문 최신으로 다시 만들기` — `window.confirm("질문을 계산기 최신 질문으로 바꿉니다. 직접 고친 질문 문구는 사라집니다. 계속할까요?")` 후 `setSteps(regenerateCalcSteps(def, steps))`. 저장은 마케터가 평소처럼 누른다(저장 시 CALC 블록 outputLabels 도 최신으로 들어간다).
- `resultBeforeContact` 계산기일 때 '상단 안내 문구'·'설명'·'제출 버튼 문구' 입력칸 옆에 `이 계산기는 결과 화면 문구를 자동으로 써요 — 여기 입력한 문구는 쓰이지 않아요.`
- 답변 방식 선택 상자에서 `job_income` 은 `직업 + 금액` 으로 표시(계산기 단계라 잠금 상태).

- [ ] **Step 1: 실패하는 테스트** — `calcSteps.test.ts`: `stepsFromCalculator(debtRelief) 6개, [1].answerType "job_income", [1].calcChoiceInput "job", [0].unit "만원", [3].unit "만원"`; `regenerateCalcSteps: prev [{calcInput:"totalDebt",varKey:"f1"},{calcInput:"assets",varKey:"f4"}] → totalDebt 단계 varKey "f1", assets "f4", debtMix 단계 varKey 없음`
- [ ] **Step 2: 실패 확인** — `cd frontend && npx vitest run src/lib/calcSteps.test.ts` → FAIL
- [ ] **Step 3: 구현** — 헬퍼 + FormEditPage 연결(저장·로드·버튼·안내)
- [ ] **Step 4: 확인** — `npx vitest run src/lib/calcSteps.test.ts` PASS, `npm run build` 에러 없음, `npm run lint` 새 경고 없음
- [ ] **Step 5: 빌더 수동 확인(Playwright, 선택)** — 로그인 필요한 화면이라 실서버 대신 빌드·단위 테스트로 갈음. 확인 못 한 점은 PROGRESS 에 적는다.
- [ ] **Step 6: 커밋** — `feat: 빌더에 계산기 질문 다시 만들기·금액 단위 저장`

### Task 7: 문서·진행 기록

**Files:**
- Modify: `docs/PROGRESS.md` (맨 위에 2026-12-04 항목: 한 일, 배포 후 사용자 할 일 2개(스펙 §11), 검증 결과·캡처 위치, 확인 못 한 것)
- Modify: `docs/ROADMAP.md` (해당 항목 상태가 있으면 갱신)

- [ ] **Step 1: 작성** — 스펙 §11 그대로 "배포 후 할 일"에 넣는다: ① 폼 33 열어 "계산기 질문 최신으로 다시 만들기" → 저장 ② 구글시트에 `진단 결과`·`불가 사유` 열 확인.
- [ ] **Step 2: 최종 검증** — `cd packages/public-ui && npx vitest run`, `cd frontend && npx vitest run && npm run build` 모두 통과
- [ ] **Step 3: 커밋·푸시** — `docs: 탕감액 계산기 개편 진행 기록` 후 `git push -u origin claude/vigilant-lamport-iyxlcz`. `main` 병합(=배포)은 사용자 확인 후.
