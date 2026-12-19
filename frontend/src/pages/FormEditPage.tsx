import { useEffect, useState } from "react";
import { Loading } from "../components/Loading";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { FolderSelect } from "../components/FolderTree";
import {
  ApiError,
  createForm,
  moveFormFolder,
  getAdvertiserNotifyStatus,
  getForm,
  getSmsStatus,
  listConsentDocs,
  listForms,
  testFormSheets,
  updateForm,
  updateFormTags,
  uploadSmsAttachment,
  type AdvertiserNotifyStatus,
  type BlockType,
  type ConsentDocumentSummary,
  type ConsentItem,
  type FormBlock,
  type FormInput,
  type FormType,
  type SmsStatus,
} from "../api/client";
import { TopBar } from "../components/TopBar";
import { HtmlComponentPicker } from "../components/HtmlComponentPicker";
import { TagEditor } from "../components/TagPicker";
import { useTagPool } from "../lib/useListTags";
import { HtmlImageUploadButton } from "../components/HtmlImageUploadButton";
import { FormRenderer } from "../components/formRenderers/FormRenderer";
import { ImageUploadField } from "../components/ImageUploadField";
import { PixelFields } from "../components/PixelFields";
import { WebhookLeadPanel } from "../components/WebhookLeadPanel";
import { OutboundUnsentPanel } from "../components/OutboundUnsentPanel";
import { CtaStyleFields } from "../components/CtaStyleFields";
import { useAuth } from "../lib/authContext";
import { useFormUsage } from "../lib/useFormUsage";
import { FormUsageCell } from "../components/FormUsageCell";
import { toast } from "../lib/toast";
import { regenerateCalcSteps, stepsFromCalculator } from "../lib/calcSteps";
import {
  CALCULATORS,
  choiceAsField,
  findCalculator,
  CalcFollowUp,
  CalcResultView,
  CompletionView,
  DEFAULT_SUBMIT_LABEL,
  descEmphasisLevel,
  GROUP_DEFAULT_CHOICES,
  groupRows,
  INPUT_FIELD_TYPES,
  isRelativeDateBound,
  blockedDays,
  minDateAfterToggle,
  resolveDateBound,
  OPTION_FIELD_TYPES,
  STEP_ANSWER_TYPES,
  STEP_CARD_TYPES,
  stepAnswerType,
  TEXT_EFFECTS,
  TEXT_SIZES,
  resolveTextBlockStyle,
  ADDRESS_TOKENS,
  buttonChoiceLayout,
} from "@leadpot/public-ui";

/**
 * 광고주 접수 알림 수신 상태 안내(V28).
 *
 * 마케터가 광고주 번호를 대신 넣던 칸을 없앤 자리다. 남의 번호로 보내면 수신 동의 근거가 없고,
 * 발신 채널이 리드팟 명의 하나라 신고 한 번에 전 고객 알림이 막힌다(docs/MESSAGING-PLAN.md §9).
 * 광고주가 포털에서 직접 등록해야 발송되므로, 여기서는 "지금 보낼 수 있는 상태인지"만 알려준다.
 */
function AdvertiserNotifyNotice({ status }: { status: AdvertiserNotifyStatus | null }) {
  if (!status) return null;

  if (!status.linked) {
    return (
      <p className="dash-sub" style={{ marginTop: 10 }}>
        ⚠️ 이 리드폼에 <b>연결된 광고주가 없어 발송되지 않습니다.</b> 켜 둔 상태는 유지되니,
        <Link to="/advertisers"> 광고주 관리</Link>에서 초대해 이 리드폼 권한을 주면 그때부터 동작합니다.
      </p>
    );
  }
  // 광고주가 '이 폼만 끔' 과 '번호 미등록' 은 마케터가 할 수 있는 조치가 다르다 — 구분해서 안내한다.
  if (status.disabledByAdvertiser) {
    return (
      <p className="dash-sub" style={{ marginTop: 10 }}>
        🔇 <b>{status.advertiserName}</b> 님이 <b>이 리드폼만 알림을 끈 상태</b>라 발송되지 않습니다.
        다른 리드폼은 정상 발송될 수 있습니다. 다시 받으려면 광고주가 직접 켜야 합니다.
      </p>
    );
  }
  if (!status.registered) {
    return (
      <p className="dash-sub" style={{ marginTop: 10 }}>
        ⚠️ <b>{status.advertiserName}</b> 님이 아직 받을 번호를 등록하지 않아 <b>발송되지 않습니다.</b>{" "}
        광고주가 광고주 페이지 &gt; 알림 설정에서 <b>기본 수신번호</b>를 한 번 넣으면
        이 리드폼을 포함해 배정된 모든 리드폼의 알림이 시작됩니다.
      </p>
    );
  }
  return (
    <p className="dash-sub" style={{ marginTop: 10 }}>
      ✅ <b>{status.advertiserName}</b> 님의{" "}
      {status.source === "FORM" ? "이 리드폼 전용 번호" : "기본 수신번호"}(
      <code>{status.phoneMasked}</code>)로 발송됩니다.
      {status.source === "ACCOUNT" && " 광고주가 배정된 모든 리드폼에 쓰는 번호입니다."}
      {" "}번호 변경·해제는 광고주 본인만 할 수 있습니다.
    </p>
  );
}

function defaultConsentItems(): ConsentItem[] {
  return [
    { title: "개인정보 수집 및 이용 동의", required: true, defaultChecked: true, linkType: "none" },
    { title: "개인정보 제3자 제공 동의", required: true, defaultChecked: true, linkType: "none" },
    { title: "광고성 정보 수신동의", required: false, defaultChecked: false, linkType: "none" },
  ];
}

// 입력 유형은 기본형·스텝형이 같은 목록(@leadpot/public-ui 의 lib/fieldTypes)을 쓴다 —
// 유형을 하나 늘리면 두 편집기에 함께 뜬다. 스텝형 답변 방식 = 카드형 + 이 목록.
// `job_income`(직업 칩 + 금액, 계산기 전용)도 직업 선택지를 저장해야 한다 — 빠지면 저장할 때 칩이 사라진다.
const OPTION_ANSWER_TYPES = [...STEP_CARD_TYPES.map((t) => t.value), ...OPTION_FIELD_TYPES, "job_income"]; // 선택지 목록이 필요한 유형
const OPTION_DESC_HIDDEN_TYPES = [...OPTION_FIELD_TYPES, "job_income"]; // 선택지별 설명은 카드형에만 보인다

/** 접은 카드 기억용(브라우저에만 저장). 매번 다시 접지 않아도 되게 한다. */
const COLLAPSE_KEY = "leadpot-form-edit-collapsed";

function loadCollapsed(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(COLLAPSE_KEY) || "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * 구글시트 주소에서 시트 ID 만 뽑는다. 사용자는 보통 주소창을 통째로 붙여넣는다:
 * `https://docs.google.com/spreadsheets/d/<ID>/edit#gid=0` → `<ID>`
 * ID 를 그대로 넣었으면 그대로 둔다. 알아볼 수 없으면 입력값을 그대로 돌려줘 서버가 판단하게 한다.
 * (백엔드 `GoogleSheetsClient.extractSpreadsheetId` 와 같은 규칙)
 */
function extractSpreadsheetId(input: string): string {
  const s = input.trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : s;
}

/**
 * 카드 제목 겸 접기 버튼.
 * 내용 숨김은 CSS 가 한다 — 카드에 `data-collapsed="true"` 면 제목 외 자식을 감춘다.
 * (JSX 구조를 건드리지 않으려는 의도적 선택 — styles/features/form-builder.css 참고)
 */
function SectionHead({ title, open, onToggle }: { title: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="card-h card-h-btn" onClick={onToggle} aria-expanded={open}>
      <span>{title}</span>
      <span className={`card-h-caret${open ? " on" : ""}`} aria-hidden="true">▾</span>
    </button>
  );
}

/**
 * 아웃바운드 웹훅(외부 API 전달) 파라미터 한 개. source 에 따라 값을 어디서 가져올지 갈린다:
 * fixed = value 그대로 / answer = varKey 로 이 리드의 답변값 조회 / builtin = 시스템 값(ip 등, value 에 키).
 */
interface OutboundWebhookParam {
  name: string;
  source: "fixed" | "answer" | "builtin" | "uniqueKey";
  timeFormat?: "full" | "short" | "date" | "none";
  suffix?: "ip" | "leadId";
  ipDigits?: number;
  value: string;
  varKey?: string;
  /** true 면 값에서 숫자만 남겨 보낸다(예: 텐핑 {#ITEM_NOH#} — 하이픈 없는 연락처). */
  digitsOnly?: boolean;
  /**
   * 한 항목을 나눠 보낼 때 고른 부분 — 없으면 답변 전체.
   * '주소 + 상세주소': address=주소만 / detail=상세주소만. '라디오 묶음': row:N = N번째(0부터) 질문의 답만.
   * '주소'·'주소 + 상세주소': tpl = addrTemplate 으로 우편번호·도로명·지번 등을 직접 조합.
   */
  part?: string;
  /** part 가 row:N 일 때 그 질문명 — 행별 답을 따로 남기기 전에 접수된 리드에서 답을 찾는 데 쓴다. */
  rowLabel?: string;
  /** part 가 tpl 일 때 주소 조합 형식 — 예: "{우편번호} {지번} {상세주소}" (주소 항목 전용, 사용자 지시 2026-10-20). */
  addrTemplate?: string;
}

interface StepData {
  question: string;
  description: string;
  /** 질문 설명 강조 단계("none"|"bold"|"red"|"redbold"). 레거시 boolean 데이터도 있을 수 있어 읽을 때는 descEmphasisLevel 로 정규화. */
  descriptionEmphasis?: string;
  answerType: string;
  placeholder: string;
  defaultText?: string;
  required: boolean;
  /** saveAs: DB 저장값 — 비면 label 을 저장한다(방문자에게 보이는 것과 저장되는 것을 다르게). */
  options: { label: string; desc: string; value?: string; saveAs?: string; blockMessage?: string }[];
  /** '라디오 묶음'의 질문 목록 — 질문마다 options 중 하나를 고른다. */
  rows?: string[];
  /**
   * 이 단계의 답이 계산기의 어느 입력인지(`totalDebt` 등). 계산기를 고르면 자동으로 붙는다.
   * 값이 계산에 들어가므로 **마케터가 답변 방식·선택지 값을 함부로 바꾸면 결과가 틀린다** →
   * 편집 화면에서 배지로 표시하고 답변 방식은 잠근다.
   */
  calcInput?: string | null;
  /** `job_income` 전용: 고른 직업 칩의 value 가 들어갈 계산 입력 키(`job`). */
  calcChoiceInput?: string;
  /** 금액 칸 단위("만원") — 공개 폼이 칸 오른쪽에 크게 붙이고 아래 한글 금액을 보여준다. */
  unit?: string;
  /** 기본 선택 — options 의 인덱스. null 이면 미리 선택하지 않는다. */
  defaultIndex?: number | null;
  /** '날짜' 선택 범위 — `YYYY-MM-DD`(고정) 또는 `+N`(오늘부터 N일 후). 비면 제한 없음. */
  minDate?: string;
  maxDate?: string;
  /** '숫자' 허용 범위 — 숫자 문자열. 비면 제한 없음. */
  minNumber?: string;
  maxNumber?: string;
  /** 주소 유형 — 지번 주소로 저장. */
  jibun?: boolean;
  /** '버튼 선택' — 다중 선택 여부 / 정렬("horizontal"|"vertical"). */
  multiple?: boolean;
  layout?: string;
  /**
   * 서버가 발급한 불변 변수키. 스텝형은 저장할 때 CHOICE 블록을 이 상태에서 새로 조립하므로,
   * 여기에 들고 있지 않으면 저장마다 키가 새로 발급되어 메시지 템플릿이 깨진다.
   */
  varKey?: string | null;
}

function newBlock(blockType: BlockType): FormBlock {
  const base: FormBlock = { sortOrder: 0, blockType };
  if (blockType === "FIELD") return { ...base, fieldType: "text", label: "새 항목", required: false };
  if (blockType === "IMAGE") return { ...base, content: { url: "", alt: "" } };
  if (blockType === "HTML") return { ...base, content: { html: "<p>안내 문구</p>" } };
  if (blockType === "TEXT") return { ...base, content: { text: "텍스트" } };
  return base;
}

/** 변수 목록·선택박스에 보여줄 항목 이름. CHOICE 는 질문 문구가 항목명 역할을 한다. */
function blockLabel(b: FormBlock): string {
  if (b.blockType === "CHOICE") {
    return ((b.content?.question as string) || "").trim() || "(질문 없음)";
  }
  return (b.label || "").trim() || "(이름 없음)";
}

/**
 * 새 스텝형 리드폼의 씨앗 질문. **자리채우기 예시**이므로 마케터의 작업물로 보지 않는다
 * ({@link isPristineSteps} 참고) — 계산기로 바꿀 때 굳이 "지워도 되나요?"를 묻지 않는다.
 */
function defaultSteps(): StepData[] {
  return [
    {
      question: "현재 가장 어려운 점은 무엇인가요?",
      description: "",
      answerType: "single",
      placeholder: "",
      required: true,
      options: [
        { label: "선택지 1", desc: "" },
        { label: "선택지 2", desc: "" },
      ],
    },
  ];
}

/** 손대지 않은 씨앗 질문 그대로인가. 계산기로 바꿀 때 확인창을 띄울지 판단한다. */
function isPristineSteps(steps: StepData[]): boolean {
  const seed = defaultSteps();
  if (steps.length !== seed.length) return false;
  return steps.every((s, i) => {
    const d = seed[i];
    return (
      s.question === d.question &&
      s.description === d.description &&
      s.answerType === d.answerType &&
      s.options.length === d.options.length &&
      s.options.every((o, oi) => o.label === d.options[oi].label)
    );
  });
}

/** 계산기를 고를 때 '상단 안내 문구'가 비어 있으면 채우는 씨앗값. */
const CALC_CONTACT_MESSAGE = "진단 결과를 전문 상담사가 자세히 설명해드립니다. 연락처를 남겨주세요.";

function defaultContactFields(): FormBlock[] {
  return [
    { sortOrder: 0, blockType: "FIELD", fieldType: "text", label: "이름", required: true, placeholder: "홍길동" },
    { sortOrder: 1, blockType: "FIELD", fieldType: "tel", label: "연락처", required: true, placeholder: "010-0000-0000" },
  ];
}

export function FormEditPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  // 새로 만들 때 넣을 폴더. 목록에서 폴더를 고른 채 '새로 만들기'를 누르면 ?folder= 로 넘어온다.
  const [searchParams] = useSearchParams();
  const [newFolderId, setNewFolderId] = useState<number | null>(() => {
    const f = Number(searchParams.get("folder"));
    return Number.isInteger(f) && f > 0 ? f : null;
  });
  // 마케터 수신번호의 기본값으로 쓴다(가입 때 입력한 내 연락처).
  const { user } = useAuth();

  const [name, setName] = useState("새 리드폼");
  // 분야(업종 구분: 개인회생·장기렌트 등, V34) — 인박스에서 분야로 거른다. '태그'(리드 손태그)와 별개.
  const [category, setCategory] = useState("");
  /** 리드당 가치(원) — 숫자만(쉼표 없이) 보관. 빈 문자열 = 미설정. 접수 순간 리드에 새겨져 수익 집계에 쓰인다(V44). */
  const [leadValue, setLeadValue] = useState("");
  // 자유 태그(V46) — 기존 리드폼은 체크할 때마다 바로 저장, 새 리드폼은 만들 때 함께 저장한다(목록에서는 보기·검색만).
  const [tags, setTags] = useState<string[]>([]);
  const tagPool = useTagPool();
  const formUsage = useFormUsage();
  const [categoryOptions, setCategoryOptions] = useState<string[]>([]); // 내 폼들의 기존 분야(datalist)
  const [formType, setFormType] = useState<FormType>("BASIC");

  // BASIC: 평면 블록 배열. 맨 위 설명 문구는 스텝형(각 단계 description)과 맞춘 기본 제공(2026-08-20).
  const [blocks, setBlocks] = useState<FormBlock[]>([
    { sortOrder: 0, blockType: "TEXT", content: { text: "여기에 리드폼 소개나 안내 문구를 입력해주세요." } },
    { sortOrder: 1, blockType: "FIELD", fieldType: "text", label: "이름", required: true, placeholder: "홍길동" },
    { sortOrder: 2, blockType: "FIELD", fieldType: "tel", label: "연락처", required: true, placeholder: "010-0000-0000" },
  ]);

  // STEP: 질문 단계 + 마지막 연락처 단계
  const [steps, setSteps] = useState<StepData[]>(defaultSteps());
  const [contactFields, setContactFields] = useState<FormBlock[]>(defaultContactFields());
  const [contactMessage, setContactMessage] = useState("");
  const [contactDescription, setContactDescription] = useState("");
  /**
   * 붙어 있는 계산기(`null` = 없음). 마케터에게는 "리드폼 종류"로 보이지만
   * 내부적으로는 STEP + CALC 블록이다 — formType 을 늘리면 BASIC/STEP 분기를 전부 3-way 로
   * 고쳐야 하고 계산기가 늘 때마다 enum 이 늘어난다.
   */
  const [calcKey, setCalcKey] = useState<string | null>(null);
  const calculator = findCalculator(calcKey);

  const [consentItems, setConsentItems] = useState<ConsentItem[]>(defaultConsentItems());
  const [consentDocs, setConsentDocs] = useState<ConsentDocumentSummary[]>([]);
  const [submitLabel, setSubmitLabel] = useState(DEFAULT_SUBMIT_LABEL);
  const [buttonColor, setButtonColor] = useState("#12b886");
  const [accentColor, setAccentColor] = useState("#3a43c0");
  /** 제출 버튼 꾸밈(글자 효과·움직임·크기·글자 크기·모서리·굵게·그림자) — styleConfig 의 btn* 키. */
  const [submitDeco, setSubmitDeco] = useState<Record<string, unknown>>({});
  const [successMode, setSuccessMode] = useState<"message" | "redirect">("message");
  const [successTitle, setSuccessTitle] = useState("신청이 완료되었습니다");
  const [successMessage, setSuccessMessage] = useState("빠른 시일 내에 연락드리겠습니다.");
  const [redirectUrl, setRedirectUrl] = useState("");
  const [requirePhone, setRequirePhone] = useState(false);
  const [allowSameIp, setAllowSameIp] = useState(true);
  const [ipDedupDays, setIpDedupDays] = useState(0);
  // 자동 승인 기간 — 켜면 접수 후 N일이 지난 신규·상담중 리드를 서버가 '완료'로 넘긴다.
  // 기준 시각(autoApproveSince)은 서버가 찍으므로 여기서 보내지 않는다(소급 적용 방지).
  const [autoApproveEnabled, setAutoApproveEnabled] = useState(false);
  const [autoApproveDays, setAutoApproveDays] = useState(7);
  const [notifyEnabled, setNotifyEnabled] = useState(true);
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [summaryHours, setSummaryHours] = useState(2);
  const [sheetsEnabled, setSheetsEnabled] = useState(false);
  // 계정의 문자 발송 권한(V25). 권한이 없으면 이 화면의 문자 설정을 비활성화하고 이유를 안내한다.
  // ⚠️ null = 아직 조회 전. 이때는 잠그지 않는다 — 권한 있는 계정에 "권한 없음"이 깜빡이면 안 된다.
  //    어차피 최종 관문은 서버다(FormService.sanitizeSmsSettings + SmsService.send).
  const [smsStatus, setSmsStatus] = useState<SmsStatus | null>(null);
  // 문자 발송 — 건당 비용이 들기 때문에 셋 다 기본 off 다.
  const [smsMarketerEnabled, setSmsMarketerEnabled] = useState(false);
  const [smsAdvertiserEnabled, setSmsAdvertiserEnabled] = useState(false);
  const [smsLeadEnabled, setSmsLeadEnabled] = useState(false);
  const [smsLeadBody, setSmsLeadBody] = useState("");
  const [smsLeadPhoneVarKey, setSmsLeadPhoneVarKey] = useState("");
  // 마케터 수신번호는 리드폼별로 지정한다(계정 연락처 하나로 묶지 않는다).
  // 체크를 켜면 내 계정 연락처가 자동으로 채워지고(아래 toggleSmsMarketer), 원하면 이 리드폼만 다른
  // 번호로 바꿀 수 있다. 그래도 비워서 저장하는 것은 허용한다 — 서버가 계정 연락처로 폴백한다.
  // ⚠️ 광고주 번호는 여기에 없다 — 광고주가 포털에서 본인이 등록한다(V28, MESSAGING-PLAN §9).
  //    남의 번호를 마케터가 대신 넣으면 수신 동의 근거가 없다. 상태만 아래 notifyStatus 로 보여준다.
  const [smsMarketerPhone, setSmsMarketerPhone] = useState("");
  const [notifyStatus, setNotifyStatus] = useState<AdvertiserNotifyStatus | null>(null);
  // 첨부: 대행사에 올려둔 파일 id 만 저장한다(우리 서버에 원본을 두지 않는다).
  // 미리보기는 방금 올린 파일에 한해 로컬 URL 로 보여준다 — id 로는 이미지를 되불러올 수 없다.
  const [smsLeadImageId, setSmsLeadImageId] = useState("");
  const [smsAttachPreview, setSmsAttachPreview] = useState("");
  const [smsAttachBusy, setSmsAttachBusy] = useState(false);
  // 구글시트: 시트 ID(주소를 붙여넣으면 ID 만 뽑아 저장) + 탭 이름(비우면 맨 앞 탭).
  const [sheetsSpreadsheetId, setSheetsSpreadsheetId] = useState("");
  const [sheetsTabName, setSheetsTabName] = useState("");
  const [sheetTest, setSheetTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [sheetTesting, setSheetTesting] = useState(false);
  // 아웃바운드 웹훅: 리드 접수 시 외부 URL 로 GET/POST 전달(인바운드 웹훅 수신의 반대 방향).
  const [outboundWebhookEnabled, setOutboundWebhookEnabled] = useState(false);
  const [outboundWebhookUrl, setOutboundWebhookUrl] = useState("");
  const [outboundWebhookMethod, setOutboundWebhookMethod] = useState<"GET" | "POST">("GET");
  const [outboundWebhookParams, setOutboundWebhookParams] = useState<OutboundWebhookParam[]>([]);
  const [tracking, setTracking] = useState<Record<string, unknown> | null>(null); // 광고 픽셀
  // 카드 접기 상태(브라우저에 기억). sec(key) 로 카드에 붙이고 SectionHead 로 제목을 그린다.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed);
  function toggleSection(key: string) {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next)); } catch { /* 저장 실패는 무시 */ }
      return next;
    });
  }
  /** 카드에 접힘 표시를 붙인다(내용 숨김은 CSS). */
  const sec = (key: string) => ({ "data-collapsed": collapsed[key] ? "true" : undefined });
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // 문자 권한 조회 — 새 리드폼에서도 필요하므로 폼 로딩과 분리한다.
  // 실패해도 화면을 막지 않는다(권한 안내가 안 뜰 뿐, 저장·발송은 서버가 판정한다).
  useEffect(() => {
    getSmsStatus().then(setSmsStatus).catch(() => {});
  }, []);

  // 분야 자동완성 — 내 폼들의 기존 분야를 datalist 로. 손으로 치면 '개인회생'/'개인 회생'으로
  // 갈려 필터가 쪼개지므로, 같은 이름을 다시 고르기 쉽게 한다. 실패해도 입력 자체는 된다.
  useEffect(() => {
    listForms()
      .then((fs) => setCategoryOptions([...new Set(fs.map((f) => f.category).filter((c): c is string => !!c))]))
      .catch(() => {});
  }, []);

  // 광고주 접수 알림 수신 상태(V28). 새 리드폼은 아직 광고주를 붙일 수 없으므로 건너뛴다.
  // 실패해도 화면을 막지 않는다 — 안내가 안 뜰 뿐이다.
  useEffect(() => {
    if (isNew) return;
    getAdvertiserNotifyStatus(Number(id)).then(setNotifyStatus).catch(() => {});
  }, [id, isNew]);

  /**
   * 마케터 접수 문자 on/off. 켤 때 수신번호가 비어 있으면 내 계정 연락처를 채워 넣는다.
   *
   * 예전에는 빈 칸 + "비우면 내 계정 연락처" 안내였는데, 어디로 오는지 눈으로 확인할 수 없었다.
   * 값을 실제로 보여주면 곧바로 다른 번호로 고칠 수 있다(담당자별 운영).
   * 끌 때는 지우지 않는다 — 다시 켜면 아까 고쳐 둔 번호가 그대로 남아 있어야 한다.
   */
  function toggleSmsMarketer(on: boolean) {
    setSmsMarketerEnabled(on);
    if (on && !smsMarketerPhone.trim() && user?.phone) {
      setSmsMarketerPhone(user.phone);
    }
  }

  useEffect(() => {
    if (isNew) return;
    getForm(Number(id))
      .then((f) => {
        setName(f.name);
        setCategory(f.category ?? "");
        setTags(f.tags ?? []);
        {
          const lv = Number(f.settingsConfig?.leadValue);
          setLeadValue(Number.isFinite(lv) && lv > 0 ? String(Math.floor(lv)) : "");
        }
        setFormType(f.formType);
        const items = f.consentConfig?.items as ConsentItem[] | undefined;
        setConsentItems(items && items.length ? items : defaultConsentItems());
        setSubmitLabel((f.submitButtonConfig?.label as string) || DEFAULT_SUBMIT_LABEL);
        setButtonColor((f.styleConfig?.buttonColor as string) || "#12b886");
        setAccentColor((f.styleConfig?.accentColor as string) || "#3a43c0");
        setSubmitDeco(pickSubmitDeco(f.styleConfig));
        const sc = f.successConfig;
        setSuccessMode((sc?.mode as "message" | "redirect") || "message");
        setSuccessTitle((sc?.title as string) || "신청이 완료되었습니다");
        setSuccessMessage((sc?.message as string) ?? "빠른 시일 내에 연락드리겠습니다.");
        setRedirectUrl((sc?.redirectUrl as string) || "");
        setRequirePhone(Boolean(f.requirePhoneVerification));
        setAllowSameIp(f.settingsConfig?.allowSameIp !== false);
        setIpDedupDays(Number(f.settingsConfig?.ipDedupDays) || 0);
        setAutoApproveEnabled(f.settingsConfig?.autoApproveEnabled === true);
        setAutoApproveDays(Number(f.settingsConfig?.autoApproveDays) || 7);
        setNotifyEnabled(f.settingsConfig?.notifyEnabled !== false);
        const hours = Number(f.settingsConfig?.telegramSummaryHours);
        setSummaryEnabled(hours > 0);
        setSummaryHours(hours || 2);
        setSheetsEnabled(f.settingsConfig?.sheetsEnabled === true);
        setSmsMarketerEnabled(f.settingsConfig?.smsMarketerEnabled === true);
        setSmsAdvertiserEnabled(f.settingsConfig?.smsAdvertiserEnabled === true);
        setSmsLeadEnabled(f.settingsConfig?.smsLeadEnabled === true);
        setSmsLeadBody((f.settingsConfig?.smsLeadBody as string) || "");
        setSmsLeadPhoneVarKey((f.settingsConfig?.smsLeadPhoneVarKey as string) || "");
        // 예전에 켜 두고 번호는 비워 둔 리드폼도, 열었을 때 실제로 어디로 가는지 보이게 채워준다
        // (서버 폴백과 같은 값이라 동작은 그대로다).
        const savedMarketerPhone = (f.settingsConfig?.smsMarketerPhone as string) || "";
        setSmsMarketerPhone(
          !savedMarketerPhone && f.settingsConfig?.smsMarketerEnabled === true && user?.phone
            ? user.phone
            : savedMarketerPhone,
        );
        setSmsLeadImageId((f.settingsConfig?.smsLeadImageId as string) || "");
        setSheetsSpreadsheetId((f.settingsConfig?.sheetsSpreadsheetId as string) || "");
        setSheetsTabName((f.settingsConfig?.sheetsTabName as string) || "");
        setOutboundWebhookEnabled(f.settingsConfig?.outboundWebhookEnabled === true);
        setOutboundWebhookUrl((f.settingsConfig?.outboundWebhookUrl as string) || "");
        setOutboundWebhookMethod((f.settingsConfig?.outboundWebhookMethod as string) === "POST" ? "POST" : "GET");
        setOutboundWebhookParams((f.settingsConfig?.outboundWebhookParams as OutboundWebhookParam[]) || []);
        setTracking(f.trackingConfig ?? null);
        const sorted = [...f.blocks].sort((a, b) => a.sortOrder - b.sortOrder);
        if (f.formType === "STEP") {
          const choiceBlocks = sorted.filter((b) => b.blockType === "CHOICE");
          setSteps(
            choiceBlocks.map((b) => ({
              varKey: b.varKey ?? null,
              question: (b.content?.question as string) || "",
              description: (b.content?.description as string) || "",
              descriptionEmphasis: descEmphasisLevel(b.content?.descriptionEmphasis),
              answerType: stepAnswerType(b), // 구 '목록형'(list_single/list_multi)은 라디오·체크박스로 열린다
              defaultText: (b.content?.defaultText as string) ?? "",
              placeholder: (b.content?.placeholder as string) || "",
              required: b.content?.required === true,
              options: ((b.content?.options as StepData["options"]) || []).map((o) => ({
                label: o.label ?? "",
                desc: o.desc ?? "",
                value: o.value,
                saveAs: o.saveAs,
                blockMessage: o.blockMessage,
              })),
              rows: (b.content?.rows as string[] | undefined) ?? [],
              defaultIndex: typeof b.content?.defaultIndex === "number" ? (b.content.defaultIndex as number) : null,
              minDate: (b.content?.minDate as string) || "",
              maxDate: (b.content?.maxDate as string) || "",
              minNumber: (b.content?.minNumber as string) || "",
              maxNumber: (b.content?.maxNumber as string) || "",
              jibun: b.content?.jibun === true,
              multiple: b.content?.multiple === true,
              layout: buttonChoiceLayout(b.content?.layout),
              calcInput: (b.content?.calcInput as string) || null,
              calcChoiceInput: (b.content?.calcChoiceInput as string) || undefined,
              unit: (b.content?.unit as string) || undefined,
            })),
          );
          // 계산기 복원 — 정의가 사라진 키(계산기를 내린 경우)는 null 로 두어 일반 스텝형으로 열린다.
          const savedCalcKey = sorted.find((b) => b.blockType === "CALC")?.content?.calcKey as string | undefined;
          setCalcKey(findCalculator(savedCalcKey) ? savedCalcKey! : null);
          setContactFields(sorted.filter((b) => b.blockType === "FIELD"));
          setContactMessage((f.typeConfig?.contactMessage as string) || "");
          setContactDescription((f.typeConfig?.contactDescription as string) || "");
        } else {
          setBlocks(sorted);
        }
      })
      .catch(() => setError("리드폼을 불러오지 못했습니다."))
      .finally(() => setLoading(false));
  }, [id, isNew]);

  // 동의 항목의 '보기' 링크로 연결할 내 동의 문서 목록
  useEffect(() => {
    listConsentDocs().then(setConsentDocs).catch(() => {});
  }, []);

  // ---- 동의 항목 편집 ----
  function patchConsent(i: number, patch: Partial<ConsentItem>) {
    setConsentItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, ...patch } : it)));
  }
  function addConsent() {
    setConsentItems((prev) => [...prev, { title: "새 동의 항목", required: false, linkType: "none" }]);
  }
  function removeConsent(i: number) {
    setConsentItems((prev) => prev.filter((_, idx) => idx !== i));
  }

  // ---- BASIC 블록 편집 ----
  function patchBlock(i: number, patch: Partial<FormBlock>) {
    setBlocks((prev) => prev.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));
  }
  function patchBlockContent(i: number, patch: Record<string, unknown>) {
    setBlocks((prev) => prev.map((b, idx) => (idx === i ? { ...b, content: { ...(b.content ?? {}), ...patch } } : b)));
  }
  function addBlock(type: BlockType) {
    setBlocks((prev) => [...prev, newBlock(type)]);
  }
  function removeBlock(i: number) {
    setBlocks((prev) => prev.filter((_, idx) => idx !== i));
  }
  function moveBlock(i: number, dir: -1 | 1) {
    setBlocks((prev) => swap(prev, i, i + dir));
  }

  // ---- STEP 편집 ----
  /**
   * 리드폼 종류 고르기. `kind` 는 "BASIC" | "STEP" | 계산기 key.
   *
   * 계산기를 고르면 질문 단계를 **덮어쓴다** — 이미 만들어둔 질문이 있으면 먼저 확인받는다.
   * 계산기에서 빠져나갈 때는 질문을 지우지 않고 계산기 표시(calcInput)만 뗀다(작업물 보존).
   */
  function pickKind(kind: string) {
    if (kind === "BASIC") {
      setFormType("BASIC");
      setCalcKey(null);
      return;
    }
    if (kind === "STEP") {
      setFormType("STEP");
      if (calcKey) setSteps((prev) => prev.map((s) => ({ ...s, calcInput: null, calcChoiceInput: undefined })));
      setCalcKey(null);
      return;
    }
    const def = findCalculator(kind);
    if (!def) return;
    if (calcKey === kind) return;
    // 질문을 직접 만드는 종류(정책자금 매칭)는 지금 질문을 그대로 두고 계산 입력 표시만 뗀다 — 덮어쓸 게 없다.
    if (def.freeSteps) {
      setFormType("STEP");
      setSteps((prev) => prev.map((s) => ({ ...s, calcInput: null, calcChoiceInput: undefined })));
      setCalcKey(kind);
      // 탕감액 계산기에서 넘어오면 그쪽이 채워둔 안내 문구가 '매칭이 완료되었습니다!' 제목을 덮어버린다 — 씨앗값이면 비운다.
      if (contactMessage === CALC_CONTACT_MESSAGE) setContactMessage("");
      if (!submitLabel.trim() || submitLabel === DEFAULT_SUBMIT_LABEL || CALCULATORS.some((c) => c.gate.submitLabel === submitLabel)) {
        setSubmitLabel(def.gate.submitLabel);
      }
      return;
    }
    // 마케터가 직접 만든 질문이 남아 있으면 덮어쓰기 전에 묻는다.
    // 손대지 않은 씨앗 질문은 작업물이 아니므로 조용히 갈아치운다(새 폼에서 확인창이 뜨면 성가시다).
    const hasOwnSteps = !isPristineSteps(steps) && steps.some((s) => !s.calcInput && s.question.trim());
    if (hasOwnSteps && !window.confirm(`'${def.name}'에 필요한 질문으로 바꿉니다. 지금 만들어둔 질문은 사라집니다. 계속할까요?`)) {
      return;
    }
    setFormType("STEP");
    setCalcKey(kind);
    setSteps(stepsFromCalculator(def));
    if (!contactMessage.trim()) {
      setContactMessage(CALC_CONTACT_MESSAGE);
    }
    // 마케터가 아직 '제출 버튼 문구'를 안 건드렸으면(씨앗값 그대로면) 계산기의 CTA로 바꿔친다.
    // 이미 뭔가 직접 입력해뒀으면 그 값이 우선이다 — 렌더러도 이 값을 그대로 쓴다(하드코딩된
    // 계산기 CTA로 조용히 덮어쓰지 않는다).
    if (!submitLabel.trim() || submitLabel === DEFAULT_SUBMIT_LABEL) {
      setSubmitLabel(def.gate.submitLabel);
    }
  }

  /**
   * "계산기 질문 최신으로 다시 만들기" — 계산기 정의가 바뀌어도(질문 추가 등) 이미 만든 폼은 옛 질문 그대로다.
   * 같은 계산기를 다시 고르면 아무 일도 안 하므로 따로 버튼을 둔다. 변수키는 이어받아 문자 템플릿을 지킨다.
   * 저장은 마케터가 평소처럼 누른다(그때 계산 결과 열 목록도 최신으로 저장된다).
   */
  function regenerateSteps() {
    const def = findCalculator(calcKey ?? undefined);
    if (!def || def.freeSteps) return;
    if (!window.confirm("질문을 계산기 최신 질문으로 바꿉니다. 직접 고친 질문 문구는 사라집니다. 계속할까요?")) return;
    setSteps(regenerateCalcSteps(def, steps));
    toast.success("최신 질문으로 바꿨습니다. 저장을 눌러야 반영됩니다.");
  }

  function patchStep(i: number, patch: Partial<StepData>) {
    setSteps((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }
  function addStep() {
    setSteps((prev) => [
      ...prev,
      { question: "새 질문", description: "", answerType: "single", placeholder: "", required: true, options: [{ label: "선택지 1", desc: "" }] },
    ]);
  }
  function removeStep(i: number) {
    setSteps((prev) => prev.filter((_, idx) => idx !== i));
  }
  function moveStep(i: number, dir: -1 | 1) {
    setSteps((prev) => swap(prev, i, i + dir));
  }
  function patchOption(si: number, oi: number, patch: Partial<StepData["options"][number]>) {
    setSteps((prev) =>
      prev.map((s, idx) =>
        idx === si ? { ...s, options: s.options.map((o, oidx) => (oidx === oi ? { ...o, ...patch } : o)) } : s,
      ),
    );
  }
  function addOption(si: number) {
    setSteps((prev) =>
      prev.map((s, idx) => (idx === si ? { ...s, options: [...s.options, { label: "", desc: "" }] } : s)),
    );
  }
  function removeOption(si: number, oi: number) {
    setSteps((prev) =>
      prev.map((s, idx) => (idx === si ? { ...s, options: s.options.filter((_, oidx) => oidx !== oi) } : s)),
    );
  }

  // ---- 연락처 필드(STEP 마지막 단계) ----
  function patchContact(i: number, patch: Partial<FormBlock>) {
    setContactFields((prev) => prev.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));
  }
  function patchContactContent(i: number, patch: Record<string, unknown>) {
    setContactFields((prev) => prev.map((b, idx) => (idx === i ? { ...b, content: { ...(b.content ?? {}), ...patch } } : b)));
  }
  function addContact() {
    setContactFields((prev) => [...prev, { sortOrder: 0, blockType: "FIELD", fieldType: "text", label: "새 항목", required: false }]);
  }
  function removeContact(i: number) {
    setContactFields((prev) => prev.filter((_, idx) => idx !== i));
  }

  // ---- 저장 데이터 조립 ----
  const builtBlocks: FormBlock[] =
    formType === "BASIC"
      ? blocks.map((b, i) => ({ ...b, sortOrder: i, stepNo: null }))
      : [
          ...steps.map((s, i) => ({
            sortOrder: i,
            stepNo: i,
            blockType: "CHOICE" as BlockType,
            varKey: s.varKey ?? null, // 기존 단계의 변수키 유지 — 새 단계는 서버가 발급한다
            content: {
              question: s.question,
              description: s.description,
              descriptionEmphasis: s.descriptionEmphasis ?? "none",
              answerType: s.answerType,
              selectType: s.answerType === "multi" ? "multi" : "single", // 하위호환
              placeholder: s.placeholder,
              defaultText: s.answerType === "text" || s.answerType === "textarea" ? s.defaultText || undefined : undefined,
              required: s.required,
              options: OPTION_ANSWER_TYPES.includes(s.answerType) ? s.options : [],
              rows: s.answerType === "radio_group" ? s.rows ?? [] : [],
              // 기본 선택 — 선택지가 있는 유형에서만 의미가 있다. 선택지 밖의 인덱스는 저장하지 않는다.
              defaultIndex:
                OPTION_ANSWER_TYPES.includes(s.answerType)
                  && typeof s.defaultIndex === "number"
                  && s.options[s.defaultIndex] != null
                  ? s.defaultIndex
                  : null,
              // 날짜 범위·지번 저장 — 해당 유형에서만 저장한다(유형을 바꾸면 남은 값이 엉뚱하게 걸리지 않게).
              minDate: s.answerType === "date" ? s.minDate || "" : "",
              maxDate: s.answerType === "date" ? s.maxDate || "" : "",
              minNumber: s.answerType === "number" ? s.minNumber || "" : "",
              maxNumber: s.answerType === "number" ? s.maxNumber || "" : "",
              jibun: isAddressType(s.answerType) && s.jibun === true,
              multiple: s.answerType === "button_choice" && s.multiple === true,
              layout: s.answerType === "button_choice" ? buttonChoiceLayout(s.layout) : "",
              // 계산기 입력 표시 — 공개 폼이 이 키로 답을 모아 계산한다(단계 순서를 바꿔도 안 깨진다).
              calcInput: s.calcInput ?? null,
              // 직업+소득 단계의 직업 키·금액 단위 — 공개 폼이 칩 값을 계산에 넣고, 칸에 '만원'을 붙인다.
              ...(s.calcInput && s.calcChoiceInput ? { calcChoiceInput: s.calcChoiceInput } : {}),
              ...(s.unit && (s.answerType === "number" || s.answerType === "job_income") ? { unit: s.unit } : {}),
            },
          })),
          // 계산기 블록은 질문 뒤·연락처 앞에 온다(결과를 보여준 다음 연락처를 받는다).
          // outputLabels 를 함께 저장하는 이유: 서버는 계산기 정의(프론트 TS)를 모르는데,
          // CSV·엑셀 내보내기 열 목록은 서버가 블록에서 만든다 → 이게 없으면 계산 결과 열이 빠진다.
          ...(calcKey
            ? [
                {
                  sortOrder: steps.length,
                  stepNo: steps.length,
                  blockType: "CALC" as BlockType,
                  content: { calcKey, outputLabels: calculator?.outputLabels ?? [] },
                },
              ]
            : []),
          ...contactFields.map((f, j) => ({
            ...f,
            stepNo: steps.length + (calcKey ? 1 : 0),
            sortOrder: steps.length + (calcKey ? 1 : 0) + j,
          })),
        ];

  // 문자 템플릿에 넣을 수 있는 변수 목록 — 서버가 변수키를 발급한(= 한 번 저장된) 답변 항목만 나온다.
  const answerBlocks = builtBlocks.filter(
    (b) => (b.blockType === "FIELD" || b.blockType === "CHOICE") && !!b.varKey,
  );
  /** 외부 API 전달의 '숫자만' 옵션은 연락처 항목에만 보인다(기본형 fieldType·스텝형 답변 방식 모두 tel). */
  const isTelVarKey = (varKey?: string) => {
    const b = answerBlocks.find((x) => x.varKey === varKey);
    if (!b) return false;
    return (b.blockType === "CHOICE" ? stepAnswerType(b) : b.fieldType) === "tel";
  };
  /** '주소 + 상세주소' 항목인지 — 주소 직접 조합의 기본 형식에 {상세주소} 를 넣을지 정한다. */
  const isAddressDetailVarKey = (varKey?: string) => {
    const b = answerBlocks.find((x) => x.varKey === varKey);
    if (!b) return false;
    return (b.blockType === "CHOICE" ? choiceAsField(b) : b).fieldType === "address_detail";
  };
  /**
   * 외부 API 전달에서 한 항목을 나눠 보낼 수 있는 부분 목록(없으면 null) — 기본형 fieldType·스텝형 답변 방식 모두.
   * '주소 + 상세주소' → 주소/상세주소, '라디오 묶음' → 질문(행)별.
   */
  const outboundPartOptions = (varKey?: string): { value: string; label: string; rowLabel?: string }[] | null => {
    const b = answerBlocks.find((x) => x.varKey === varKey);
    if (!b) return null;
    const f = b.blockType === "CHOICE" ? choiceAsField(b) : b;
    if (f.fieldType === "address_detail") {
      return [
        { value: "", label: "하나로 보내기 (주소 + 상세주소)" },
        { value: "address", label: "따로 보내기 — 주소만" },
        { value: "detail", label: "따로 보내기 — 상세주소만" },
        { value: "tpl", label: "직접 조합 — {우편번호} {도로명} {지번} …" },
      ];
    }
    if (f.fieldType === "address") {
      return [
        { value: "", label: "저장된 주소 그대로 ((우편번호) 주소)" },
        { value: "tpl", label: "직접 조합 — {우편번호} {도로명} {지번} …" },
      ];
    }
    if (f.fieldType === "radio_group") {
      return [
        { value: "", label: "하나로 보내기 (모든 질문: 답)" },
        ...groupRows(f).map((r, ri) => ({ value: `row:${ri}`, label: `따로 보내기 — ${r || `질문 ${ri + 1}`}`, rowLabel: r || `질문 ${ri + 1}` })),
      ];
    }
    return null;
  };
  // 국내 문자 과금 기준(EUC-KR): 한글 2byte. 90byte 를 넘으면 LMS 로 전환되어 단가가 오른다.
  const smsBytes = [...smsLeadBody].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
  /**
   * 문자 설정을 잠글지. 권한 조회 전(null)에는 잠그지 않는다 — 권한 있는 계정에 "권한 없음"이
   * 깜빡이는 편이 더 나쁘다. 조회가 실패해도 잠기지 않는다(서버가 최종 관문이라 안전하다).
   */
  const smsBlocked = smsStatus !== null && !smsStatus.smsEnabled;

  /** 첨부 업로드 — 규격(JPG·200KB) 변환은 서버가 하므로 원본을 그대로 올린다. */
  async function onAttach(file: File) {
    setSmsAttachBusy(true);
    try {
      const r = await uploadSmsAttachment(file);
      setSmsLeadImageId(r.imageId);
      setSmsAttachPreview(URL.createObjectURL(file));
      toast.success(`첨부했습니다. (${Math.round(r.bytes / 1024)}KB 로 변환) 저장해야 적용됩니다.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "첨부에 실패했습니다.");
    } finally {
      setSmsAttachBusy(false);
    }
  }

  const formData: FormInput = {
    name,
    category: category.trim() || null,
    formType,
    requirePhoneVerification: requirePhone,
    consentConfig: { items: consentItems },
    submitButtonConfig: { label: submitLabel },
    successConfig: { mode: successMode, title: successTitle, message: successMessage, redirectUrl },
    styleConfig: { buttonColor, accentColor, ...submitDeco },
    typeConfig: { contactMessage, contactDescription },
    settingsConfig: {
      leadValue: leadValue ? Number(leadValue) : null,
      allowSameIp,
      ipDedupDays,
      autoApproveEnabled,
      autoApproveDays,
      notifyEnabled,
      telegramSummaryHours: summaryEnabled ? summaryHours : undefined,
      sheetsEnabled,
      smsMarketerEnabled,
      smsAdvertiserEnabled,
      smsLeadEnabled,
      smsLeadBody: smsLeadBody.trim(),
      smsLeadPhoneVarKey,
      smsMarketerPhone: smsMarketerPhone.replace(/[^0-9]/g, ""),
      // smsAdvertiserPhone 은 더 이상 보내지 않는다 — 광고주가 포털에서 직접 등록한다(V28).
      // 기존에 저장된 값은 서버가 읽지 않으므로 발송에 쓰이지 않는다.
      smsLeadImageId,
      sheetsSpreadsheetId: extractSpreadsheetId(sheetsSpreadsheetId),
      sheetsTabName: sheetsTabName.trim(),
      outboundWebhookEnabled,
      outboundWebhookUrl: outboundWebhookUrl.trim(),
      outboundWebhookMethod,
      outboundWebhookParams: outboundWebhookParams.filter((p) => p.name.trim()),
    },
    trackingConfig: tracking ?? undefined,
    blocks: builtBlocks,
  };

  async function onSave() {
    setError("");
    if (formType === "STEP") {
      for (const [i, item] of steps.entries()) {
        if (item.answerType !== "single") continue;
        const empty = item.options.findIndex((o) => o.blockMessage != null && !o.blockMessage.trim());
        if (empty >= 0) {
          toast.error(`${i + 1}단계 ${empty + 1}번 선택지의 진행 차단 안내를 입력해주세요.`);
          return;
        }
        if (item.options.length && item.options.every((o) => o.blockMessage)) {
          toast.error(`${i + 1}단계에 진행 가능한 선택지를 하나 이상 남겨주세요.`);
          return;
        }
      }
    }
    setSaving(true);
    try {
      if (isNew) {
        const created = await createForm(formData);
        if (tags.length > 0) {
          await updateFormTags(created.id, tags).catch(() =>
            toast.error("리드폼은 만들었지만 태그를 저장하지 못했습니다. 편집 화면에서 다시 달아주세요."),
          );
        }
        if (newFolderId != null) {
          await moveFormFolder(created.id, newFolderId).catch(() =>
            toast.error("리드폼은 만들었지만 폴더에 넣지 못했습니다. 목록에서 끌어다 옮겨주세요."),
          );
        }
      } else await updateForm(Number(id), formData);
      toast.success(isNew ? "리드폼을 만들었습니다." : "리드폼을 저장했습니다.");
      navigate("/forms");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "저장에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  }

  async function onTestSheets() {
    if (isNew) return;
    setSheetTest(null);
    setSheetTesting(true);
    try {
      const r = await testFormSheets(Number(id));
      if (r.results.length === 0) {
        setSheetTest({ ok: false, text: "구글시트가 켜져 있고 웹앱 URL 이 저장돼 있어야 테스트됩니다. 저장 후 다시 시도하세요." });
      } else {
        const s = r.results[0];
        setSheetTest({ ok: s.ok, text: s.ok ? "전송 성공 — 시트에 테스트 행이 추가됐는지 확인하세요." : s.message });
      }
    } catch (err) {
      setSheetTest({ ok: false, text: err instanceof ApiError ? err.message : "테스트에 실패했습니다." });
    } finally {
      setSheetTesting(false);
    }
  }

  // ---- 아웃바운드 웹훅 파라미터 편집 ----
  function addOutboundParam() {
    setOutboundWebhookParams((prev) => [...prev, { name: "", source: "fixed", value: "" }]);
  }
  function patchOutboundParam(i: number, patch: Partial<OutboundWebhookParam>) {
    setOutboundWebhookParams((prev) => prev.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));
  }
  function removeOutboundParam(i: number) {
    setOutboundWebhookParams((prev) => prev.filter((_, idx) => idx !== i));
  }

  if (loading) return <Loading full />;

  return (
    <div className="app-shell">
      <TopBar />
      <main className="wrap form-edit">
        <div className="dash-head">
          <div>
            <p className="eyebrow">{isNew ? "새 리드폼" : "리드폼 편집"}</p>
            <input className="input form-name" value={name} onChange={(e) => setName(e.target.value)} />
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
              <span className="dash-sub" style={{ fontSize: 12.5, flex: "none" }}>분야</span>
              <input
                className="input"
                style={{ width: 180, fontSize: 13.5, padding: "6px 10px" }}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="예: 개인회생"
                maxLength={50}
                list="form-category-options"
                title="업종 구분(개인회생·장기렌트 등). 지정한 이후 접수되는 리드부터 새겨지며, 인박스에서 이 분야로 걸러 볼 수 있습니다. 기존 리드는 인박스에서 체크해 일괄 지정하세요"
              />
              <datalist id="form-category-options">
                {categoryOptions.map((c) => <option key={c} value={c} />)}
              </datalist>
              <span className="dash-sub" style={{ fontSize: 12.5, flex: "none", marginLeft: 8 }}>리드당 가치</span>
              <input
                className="input"
                style={{ width: 130, fontSize: 13.5, padding: "6px 10px", textAlign: "right" }}
                inputMode="numeric"
                value={leadValue ? Number(leadValue).toLocaleString("ko-KR") : ""}
                onChange={(e) => setLeadValue(e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 9))}
                placeholder="예: 10,000"
                title="리드 1건의 가치(원). 이 리드폼으로 리드가 접수될 때마다 이 금액이 수익으로 잡힙니다(통계·대시보드). 나중에 바꿔도 이미 들어온 리드의 수익은 그대로입니다."
              />
              <span className="dash-sub" style={{ fontSize: 12.5, flex: "none" }}>원</span>
              <span
                className="dash-sub"
                style={{ fontSize: 12.5, flex: "none", marginLeft: 8 }}
                title={isNew ? "리드폼을 만들 때 함께 저장됩니다" : "태그는 체크하는 즉시 저장됩니다"}
              >
                태그
              </span>
              <TagEditor
                tags={tags}
                pool={tagPool.pool}
                save={async (next) => {
                  if (isNew) {
                    setTags(next);
                    return;
                  }
                  try {
                    const r = await updateFormTags(Number(id), next);
                    setTags(r.tags);
                    tagPool.refresh();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : "태그 저장에 실패했습니다.");
                  }
                }}
              />
            </div>
            {!isNew && (
              <div className="form-usage-line">
                <span className="dash-sub" style={{ fontSize: 12.5, flex: "none" }}>사용 중인 랜딩</span>
                <FormUsageCell landings={formUsage.usageOf(Number(id))} loaded={formUsage.loaded} max={10} />
              </div>
            )}
          </div>
          <div className="edit-actions">
            {isNew && <FolderSelect kind="FORM" value={newFolderId} onChange={setNewFolderId} />}
            <button className="btn btn-ghost" onClick={() => navigate("/forms")}>취소</button>
            {/* 모바일 전용: 미리보기는 편집 영역 아래에 쌓이므로 바로 내려가는 버튼(PC 에선 숨김) */}
            <button type="button" className="btn btn-ghost m-only" onClick={() => document.querySelector(".preview-panel")?.scrollIntoView({ behavior: "smooth" })}>
              미리보기
            </button>
            <button className="btn btn-primary" onClick={onSave} disabled={saving}>
              {saving ? "저장 중…" : "리드폼 저장"}
            </button>
          </div>
        </div>

        {/* 리드폼 종류 — 계산기도 하나의 종류로 보인다(내부적으로는 STEP + CALC 블록) */}
        <div className="calc-kind-grid" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`calc-kind ${formType === "BASIC" ? "sel" : ""}`}
            onClick={() => pickKind("BASIC")}
          >
            <span className="calc-kind-name">기본형</span>
            <span className="calc-kind-desc">한 화면에 항목을 쭉 나열합니다. 가장 단순합니다.</span>
          </button>
          <button
            type="button"
            className={`calc-kind ${formType === "STEP" && !calcKey ? "sel" : ""}`}
            onClick={() => pickKind("STEP")}
          >
            <span className="calc-kind-name">스텝형</span>
            <span className="calc-kind-desc">질문을 한 번에 하나씩 물어보고 마지막에 연락처를 받습니다.</span>
          </button>
          {CALCULATORS.map((c) => (
            <button
              key={c.key}
              type="button"
              className={`calc-kind ${calcKey === c.key ? "sel" : ""}`}
              onClick={() => pickKind(c.key)}
            >
              <span className="calc-kind-name">{c.icon ?? "🧮"} {c.name}</span>
              <span className="calc-kind-desc">{c.description}</span>
            </button>
          ))}
        </div>

        {error && <p className="auth-error">{error}</p>}

        <div className="edit-grid">
          <div className="edit-panel">
            {formType === "BASIC" ? (
              <div className="card card-pad" {...sec("blocks")}>
                <SectionHead title="본문 블록" open={!collapsed.blocks} onToggle={() => toggleSection("blocks")} />
                {blocks.map((b, i) => (
                  <div className="block-editor" key={i}>
                    <div className="block-editor-head">
                      <span className="pill">{blockTypeLabel(b.blockType)}</span>
                      <div className="block-editor-ctrl">
                        <button className="btn btn-ghost btn-sm" onClick={() => moveBlock(i, -1)} disabled={i === 0}>↑</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => moveBlock(i, 1)} disabled={i === blocks.length - 1}>↓</button>
                        <button className="btn btn-ghost btn-sm danger" onClick={() => removeBlock(i)}>삭제</button>
                      </div>
                    </div>
                    <BlockFields block={b} onPatch={(p) => patchBlock(i, p)} onContent={(p) => patchBlockContent(i, p)} />
                  </div>
                ))}
                <div className="add-block-row">
                  <button className="btn btn-ghost btn-sm" onClick={() => addBlock("FIELD")}>+ 입력 항목</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => addBlock("IMAGE")}>+ 이미지</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => addBlock("HTML")}>+ HTML</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => addBlock("TEXT")}>+ 텍스트</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => addBlock("DIVIDER")}>+ 구분선</button>
                </div>
              </div>
            ) : (
              <>
                <div className="card card-pad" {...sec("steps")}>
                  <SectionHead title="질문 단계" open={!collapsed.steps} onToggle={() => toggleSection("steps")} />
                  {calculator?.freeSteps && !collapsed.steps && (
                    <div className="calc-info" style={{ marginBottom: 12 }}>
                      <strong>{calculator.name}</strong>은 질문을 스텝형처럼 <strong>직접 만드는</strong> 종류입니다
                      (예: 상호명 · 업종 · 지역 · 연매출 · 신용점수). 질문 문구에 <code>(25% 매칭 완료)</code>처럼 진행률을 넣어도 좋습니다.
                      <br />
                      마지막 질문 뒤 <strong>'{calculator.preGateLoading?.title}' 로딩(3초)</strong> → <strong>'{calculator.gate.title}' 연락처 단계</strong> →
                      접수 후 <strong>완료 화면 설정</strong> 순서로 진행됩니다. 실제 계산은 하지 않고, 답변은 일반 질문처럼 리드에 저장됩니다.
                      <br />
                      연락처 단계 제목·강조 문구는 아래 '마지막 단계 · 연락처'의 상단 안내 문구·설명으로 바꿀 수 있습니다.
                    </div>
                  )}
                  {calculator && !calculator.freeSteps && !collapsed.steps && (
                    <div className="calc-info" style={{ marginBottom: 12 }}>
                      <strong>{calculator.name}</strong>에 필요한 질문이 자동으로 만들어졌습니다.
                      질문 문구·설명은 자유롭게 고쳐도 되지만, <strong>보라색 배지가 붙은 단계는 계산에 쓰이므로
                      지우거나 답변 방식을 바꾸면 결과가 틀어집니다.</strong>
                      <br />
                      {calculator.resultBeforeContact ? (
                        <>
                          질문 뒤에 <strong>'{calculator.preGateLoading?.title}' 로딩</strong>이 나오고,{" "}
                          <strong>진단 결과와 연락처 입력이 한 화면</strong>에 나옵니다. 접수 후에는 <strong>완료 화면 설정</strong>이 보입니다.
                        </>
                      ) : (
                        <>
                          질문 뒤에 <strong>계산 결과 단계</strong>가 자동으로 붙고, 그 다음이 연락처 단계입니다.
                        </>
                      )}
                      <br />
                      계산 결과는 리드에 함께 저장되어 <strong>구글시트 열·문자/알림톡 변수</strong>(
                      <code>{"{{예상 탕감액}}"}</code>)로 바로 쓸 수 있고, <strong>픽셀</strong>도 그대로 동작합니다.
                      <div style={{ marginTop: 10 }}>
                        <button className="btn btn-ghost btn-sm" type="button" onClick={regenerateSteps}>
                          계산기 질문 최신으로 다시 만들기
                        </button>
                      </div>
                    </div>
                  )}
                  {steps.map((s, i) => (
                    <div className="block-editor" key={i}>
                      <div className="block-editor-head">
                        <span className="pill i">단계 {i + 1}</span>
                        {s.calcInput && <span className="calc-input-badge">계산 입력</span>}
                        <div className="block-editor-ctrl">
                          <button className="btn btn-ghost btn-sm" onClick={() => moveStep(i, -1)} disabled={i === 0}>↑</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => moveStep(i, 1)} disabled={i === steps.length - 1}>↓</button>
                          <button className="btn btn-ghost btn-sm danger" onClick={() => removeStep(i)} disabled={steps.length === 1}>삭제</button>
                        </div>
                      </div>
                      <div className="field">
                        <label>질문</label>
                        <input className="input" value={s.question} onChange={(e) => patchStep(i, { question: e.target.value })} />
                      </div>
                      <div className="field">
                        <label>설명(선택)</label>
                        <input className="input" value={s.description} onChange={(e) => patchStep(i, { description: e.target.value })} />
                        <div className="field" style={{ marginTop: 6, marginBottom: 0, maxWidth: 220 }}>
                          <label>강조</label>
                          <select
                            className="input"
                            value={s.descriptionEmphasis ?? "none"}
                            onChange={(e) => patchStep(i, { descriptionEmphasis: e.target.value })}
                          >
                            <option value="none">강조 없음</option>
                            <option value="bold">1단계 (굵게)</option>
                            <option value="red">2단계 (빨간 글씨)</option>
                            <option value="redbold">3단계 (빨간 굵게)</option>
                          </select>
                        </div>
                      </div>
                      <div className="field">
                        <label>답변 방식</label>
                        {/* 계산 입력은 답변 방식을 잠근다 — 숫자 입력을 장문으로 바꾸면 계산이 조용히 깨진다. */}
                        <select
                          className="input"
                          value={s.answerType}
                          disabled={!!s.calcInput}
                          onChange={(e) => patchStep(i, answerTypePatch(s, e.target.value))}
                        >
                          {STEP_ANSWER_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>{t.label}</option>
                          ))}
                          {/* 계산기 전용 답변 방식 — 목록엔 없지만 잠긴 칸에 이름은 보여야 한다. */}
                          {s.answerType === "job_income" && <option value="job_income">직업 + 금액</option>}
                        </select>
                        {s.calcInput && <span className="calc-lock-hint">계산에 쓰이는 단계라 답변 방식은 고정입니다.</span>}
                      </div>
                      <label className="fr-check" style={{ marginBottom: 10 }}>
                        <input type="checkbox" checked={s.required} onChange={(e) => patchStep(i, { required: e.target.checked })} /> 필수 (답해야 다음 단계로 진행)
                      </label>
                      {OPTION_ANSWER_TYPES.includes(s.answerType) ? (
                        <>
                          {s.answerType === "radio_group" && <GroupRowsEditor rows={s.rows ?? []} onChange={(rows) => patchStep(i, { rows })} />}
                          {s.answerType === "button_choice" && (
                            <FieldTypeExtras type={s.answerType} values={{ multiple: s.multiple, layout: s.layout }} onChange={(p) => patchStep(i, p)} />
                          )}
                          <label className="mini-label">선택지{s.answerType === "radio_group" ? " (모든 질문에 공통)" : ""}</label>
                          {s.options.map((o, oi) => (
                            <div key={oi}>
                              <div className="opt-row">
                                <input className="input" placeholder="선택지 제목" value={o.label} onChange={(e) => patchOption(i, oi, { label: e.target.value })} />
                                {!OPTION_DESC_HIDDEN_TYPES.includes(s.answerType) && (
                                  <input className="input" placeholder="설명(선택)" value={o.desc} onChange={(e) => patchOption(i, oi, { desc: e.target.value })} />
                                )}
                                {s.answerType !== "job_income" && <input
                                  className="input"
                                  placeholder="DB 저장값(선택)"
                                  title="방문자에게는 선택지 제목이 보이고, 리드(DB)에는 이 값이 저장됩니다. 비우면 제목 그대로 저장됩니다."
                                  value={o.saveAs ?? ""}
                                  onChange={(e) => patchOption(i, oi, { saveAs: e.target.value })}
                                />}
                                {/* 계산 입력의 선택지는 계산에 들어가는 숫자를 따로 갖는다 — 비면 계산이 0으로 처리된다. */}
                                {s.calcInput && (
                                  <input
                                    className="input"
                                    style={{ maxWidth: 110 }}
                                    placeholder="계산값"
                                    value={o.value ?? ""}
                                    onChange={(e) => patchOption(i, oi, { value: e.target.value })}
                                  />
                                )}
                                <button className="btn btn-ghost btn-sm danger" onClick={() => removeOption(i, oi)}>×</button>
                              </div>
                              {s.answerType === "single" && (
                                <div style={{ marginBottom: 14 }}>
                                  <label className="fr-check">
                                    <input type="checkbox" checked={o.blockMessage != null}
                                      onChange={(e) => patchOption(i, oi, { blockMessage: e.target.checked ? "" : undefined })} />
                                    선택 시 안내 후 진행 차단
                                  </label>
                                  {o.blockMessage != null && (
                                    <>
                                      <textarea className="input" rows={2} style={{ marginTop: 6 }}
                                        aria-label={`${o.label || oi + 1} 진행 차단 안내`}
                                        placeholder="예) 현재 서울 거주자만 신청할 수 있습니다."
                                        value={o.blockMessage} onChange={(e) => patchOption(i, oi, { blockMessage: e.target.value })} />
                                      <span className="field-optional">하단에 “잘못 입력하셨다면 다시 선택해주세요.”가 자동으로 표시됩니다.</span>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                          <button className="btn btn-ghost btn-sm" onClick={() => addOption(i)}>+ 선택지</button>
                          <span className="field-optional" style={{ display: "block", marginTop: 4 }}>
                            'DB 저장값'을 넣으면 방문자에게는 선택지 제목이 보이고, 리드에는 저장값이 기록됩니다.
                          </span>
                          <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
                            <label>기본 선택</label>
                            <select
                              className="input"
                              value={s.defaultIndex ?? ""}
                              onChange={(e) => patchStep(i, { defaultIndex: e.target.value === "" ? null : Number(e.target.value) })}
                            >
                              <option value="">없음 (미리 선택하지 않음)</option>
                              {s.options.map((o, oi) => (
                                <option key={oi} value={oi}>{o.label || `선택지 ${oi + 1}`}</option>
                              ))}
                            </select>
                            <span className="field-optional" style={{ marginTop: 4 }}>
                              방문자에게 미리 선택된 상태로 보입니다. 그대로 두면 그 값으로 접수됩니다.
                            </span>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="field">
                            <label>플레이스홀더(선택)</label>
                            <input className="input" value={s.placeholder} onChange={(e) => patchStep(i, { placeholder: e.target.value })} />
                          </div>
                          <FieldTypeExtras
                            type={s.answerType}
                            values={{ defaultText: s.defaultText, minDate: s.minDate, maxDate: s.maxDate, minNumber: s.minNumber, maxNumber: s.maxNumber, jibun: s.jibun }}
                            onChange={(p) => patchStep(i, p)}
                          />
                        </>
                      )}
                    </div>
                  ))}
                  <div className="add-block-row">
                    <button className="btn btn-ghost btn-sm" onClick={addStep}>+ 단계 추가</button>
                  </div>
                </div>

                <div className="card card-pad" style={{ marginTop: 16 }} {...sec("contact")}>
                  <SectionHead title="마지막 단계 · 연락처" open={!collapsed.contact} onToggle={() => toggleSection("contact")} />
                  <div className="field">
                    <label>상단 안내 문구(선택)</label>
                    <input className="input" placeholder="예: 마지막 정보를 입력하면 분석 내용을 바로 보내드립니다!" value={contactMessage} onChange={(e) => setContactMessage(e.target.value)} />
                    <div className="field" style={{ marginTop: 6, marginBottom: 0 }}>
                      <label>안내 문구 설명(선택)</label>
                      <input
                        className="input"
                        placeholder="예: 평일 09~18시 전문 상담사가 직접 안내드립니다."
                        value={contactDescription}
                        onChange={(e) => setContactDescription(e.target.value)}
                      />
                    </div>
                    {calculator?.resultBeforeContact && (
                      <span className="calc-lock-hint">이 계산기는 결과 화면 문구를 자동으로 써요 — 여기 입력한 문구는 쓰이지 않아요.</span>
                    )}
                  </div>
                  {contactFields.map((b, i) => (
                    <div className="block-editor" key={i}>
                      <div className="block-editor-head">
                        <span className="pill">입력 항목</span>
                        <button className="btn btn-ghost btn-sm danger" onClick={() => removeContact(i)}>삭제</button>
                      </div>
                      <BlockFields block={b} onPatch={(p) => patchContact(i, p)} onContent={(p) => patchContactContent(i, p)} />
                    </div>
                  ))}
                  <div className="add-block-row">
                    <button className="btn btn-ghost btn-sm" onClick={addContact}>+ 입력 항목</button>
                  </div>
                </div>
              </>
            )}

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("consent")}>
              <SectionHead title="동의 항목" open={!collapsed.consent} onToggle={() => toggleSection("consent")} />
              {consentItems.map((it, i) => (
                <div className="block-editor" key={i}>
                  <div className="block-editor-head">
                    <input
                      className="input"
                      style={{ flex: 1, marginRight: 8 }}
                      value={it.title}
                      onChange={(e) => patchConsent(i, { title: e.target.value })}
                    />
                    <button className="btn btn-ghost btn-sm danger" onClick={() => removeConsent(i)}>삭제</button>
                  </div>
                  <div className="block-row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
                    <label className="fr-check">
                      <input type="checkbox" checked={it.required} onChange={(e) => patchConsent(i, { required: e.target.checked })} /> 필수
                    </label>
                    <label className="fr-check">
                      <input type="checkbox" checked={Boolean(it.defaultChecked)} onChange={(e) => patchConsent(i, { defaultChecked: e.target.checked })} /> 기본 체크
                    </label>
                    <div className="field" style={{ flex: 1, marginBottom: 0, minWidth: 140 }}>
                      <label>보기 링크</label>
                      <select
                        className="input"
                        value={it.linkType}
                        onChange={(e) => patchConsent(i, { linkType: e.target.value as ConsentItem["linkType"] })}
                      >
                        <option value="none">없음</option>
                        <option value="external">외부 URL</option>
                        <option value="document">동의 문서</option>
                      </select>
                    </div>
                  </div>
                  {it.linkType === "external" && (
                    <div className="field" style={{ marginTop: 8 }}>
                      <label>URL</label>
                      <input className="input" placeholder="https://…" value={it.url ?? ""} onChange={(e) => patchConsent(i, { url: e.target.value })} />
                    </div>
                  )}
                  {it.linkType === "document" && (
                    <div className="field" style={{ marginTop: 8 }}>
                      <label>연결할 동의 문서</label>
                      <select
                        className="input"
                        value={it.documentId ?? ""}
                        onChange={(e) => patchConsent(i, { documentId: e.target.value ? Number(e.target.value) : null })}
                      >
                        <option value="">문서 선택…</option>
                        {consentDocs.map((d) => (
                          <option key={d.id} value={d.id}>{d.title}</option>
                        ))}
                      </select>
                      <span className="field-optional" style={{ marginTop: 4 }}>
                        <Link to="/consent-docs/new" target="_blank">+ 새 동의 문서 만들기</Link>
                      </span>
                    </div>
                  )}
                </div>
              ))}
              <div className="add-block-row">
                <button className="btn btn-ghost btn-sm" onClick={addConsent}>+ 동의 항목</button>
              </div>
            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("submit")}>
              <SectionHead title="제출" open={!collapsed.submit} onToggle={() => toggleSection("submit")} />
              <div className="field">
                <label>제출 버튼 문구</label>
                <input className="input" value={submitLabel} onChange={(e) => setSubmitLabel(e.target.value)} />
                {calculator?.resultBeforeContact && (
                  <span className="calc-lock-hint">이 계산기는 결과 화면 문구를 자동으로 써요 — 여기 입력한 문구는 쓰이지 않아요.</span>
                )}
              </div>
            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("design")}>
              <SectionHead title="디자인 · 색상" open={!collapsed.design} onToggle={() => toggleSection("design")} />
              <ColorField label="제출 버튼 색" value={buttonColor} onChange={setButtonColor} />
              <ColorField label="리드폼 포인트 색 (진행바·선택·강조)" value={accentColor} onChange={setAccentColor} />
              <CtaStyleFields
                block={submitDeco}
                hideColors
                onPatch={(p) =>
                  setSubmitDeco((prev) => {
                    const next = { ...prev, ...p };
                    // undefined 는 '기본값'이므로 키째 지워 styleConfig 를 깔끔하게 유지한다.
                    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
                    return next;
                  })
                }
              />
            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("success")}>
              <SectionHead title="제출 완료 후" open={!collapsed.success} onToggle={() => toggleSection("success")} />
              <div className="field">
                <label>완료 처리</label>
                <select className="input" value={successMode} onChange={(e) => setSuccessMode(e.target.value as "message" | "redirect")}>
                  <option value="message">감사 메시지 표시</option>
                  <option value="redirect">다른 링크로 이동</option>
                </select>
              </div>
              {successMode === "message" ? (
                <>
                  <div className="field">
                    <label>완료 제목</label>
                    <input className="input" value={successTitle} onChange={(e) => setSuccessTitle(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>안내 문구</label>
                    <textarea className="input" rows={2} value={successMessage} onChange={(e) => setSuccessMessage(e.target.value)} />
                  </div>
                </>
              ) : (
                <div className="field">
                  <label>이동할 URL</label>
                  <input className="input" placeholder="https://…" value={redirectUrl} onChange={(e) => setRedirectUrl(e.target.value)} />
                </div>
              )}
            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("options")}>
              <SectionHead title="옵션" open={!collapsed.options} onToggle={() => toggleSection("options")} />
              <label className="fr-check">
                <input type="checkbox" checked={requirePhone} onChange={(e) => setRequirePhone(e.target.checked)} /> 휴대폰 본인인증 사용
              </label>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                켜면 방문자가 <strong>첫 번째 연락처 항목</strong>으로 문자 인증번호를 받아 입력해야 제출할 수 있습니다.
                인증한 리드는 DB 목록에 "인증" 표시가 붙습니다. 인증 문자 비용은 리드팟이 부담합니다.
                (인증 문자를 보낼 수 없는 상황이면 접수를 막지 않고 미인증으로 받습니다.)
              </p>
              {requirePhone && !(formType === "BASIC" ? blocks : contactFields).some((b) => b.blockType === "FIELD" && b.fieldType === "tel") && (
                <p className="auth-error" style={{ marginTop: 6 }}>
                  연락처 항목이 없어 인증이 동작하지 않습니다. 입력 유형이 '연락처'인 항목을 추가해주세요.
                </p>
              )}
              <div className="dedup-row" style={{ marginTop: 14 }}>
                <label className="fr-check">
                  <input type="checkbox" checked={allowSameIp} onChange={(e) => setAllowSameIp(e.target.checked)} /> 동일 IP 접수 허용
                </label>
                {!allowSameIp && (
                  <div className="dedup-days">
                    <span className="dedup-days-label">차단</span>
                    <input className="input dedup-days-input" type="number" min={0} value={ipDedupDays} onChange={(e) => setIpDedupDays(Number(e.target.value) || 0)} />
                    <span className="dedup-days-label">일 (0=전체)</span>
                  </div>
                )}
              </div>
              <div className="dedup-row" style={{ marginTop: 14 }}>
                <label className="fr-check">
                  <input
                    type="checkbox"
                    checked={autoApproveEnabled}
                    onChange={(e) => setAutoApproveEnabled(e.target.checked)}
                  />{" "}
                  자동 승인 기간 사용
                </label>
                {autoApproveEnabled && (
                  <div className="dedup-days">
                    <span className="dedup-days-label">접수 후</span>
                    <input
                      className="input dedup-days-input"
                      type="number"
                      min={1}
                      max={3650}
                      value={autoApproveDays}
                      onChange={(e) => setAutoApproveDays(Number(e.target.value) || 1)}
                    />
                    <span className="dedup-days-label">일</span>
                  </div>
                )}
              </div>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                {autoApproveEnabled ? (
                  <>
                    접수 후 <b>{autoApproveDays}일</b>이 지나도 <b>신규·상담중</b>인 리드를 자동으로 <b>완료</b>로 넘깁니다.
                    리드 이력에 자동 메모가 남고, <b>불량·이미 완료·휴지통</b> 리드는 건드리지 않습니다.
                    <br />
                    <b>지금 쌓여 있는 리드에는 적용되지 않습니다</b> — 저장 이후 접수된 리드부터 대상입니다.
                    (껐다 다시 켜면 그 시점부터 새로 시작합니다)
                  </>
                ) : (
                  <>켜면 오래 방치된 리드를 지정한 일수 뒤에 자동으로 완료 처리합니다. 끄면 자동 처리를 하지 않습니다.</>
                )}
              </p>
              <label className="fr-check" style={{ marginTop: 14 }}>
                <input type="checkbox" checked={notifyEnabled} onChange={(e) => setNotifyEnabled(e.target.checked)} /> 실시간 텔레그램 알림 받기
              </label>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                새 리드가 접수될 때마다 한 건씩 보냅니다.
              </p>
              <label className="fr-check" style={{ marginTop: 14 }}>
                <input type="checkbox" checked={summaryEnabled} onChange={(e) => setSummaryEnabled(e.target.checked)} />
                텔레그램 통계 알림 받기
              </label>
              {summaryEnabled && (
                <div style={{ marginTop: 10 }}>
                  <label className="dedup-days">
                    <span className="dedup-days-label">알림 간격</span>
                    <select className="input" style={{ width: "auto" }} aria-label="통계 알림 간격"
                      value={summaryHours} onChange={(e) => setSummaryHours(Number(e.target.value))}>
                      {Array.from({ length: 24 }, (_, i) => (
                        <option key={i + 1} value={i + 1}>{i + 1}시간마다</option>
                      ))}
                    </select>
                  </label>
                  <p className="dash-sub" style={{ marginTop: 6 }}>
                    처음 켜거나 간격을 바꿔 저장한 시점부터 {summaryHours}시간마다 이 폼의 접수 건수를 보냅니다.
                    휴지통은 제외하며, 접수가 없어도 0건으로 알려드립니다.
                  </p>
                  <p className="dash-sub" style={{ marginTop: 6 }}>
                    예시 · 지난 {summaryHours}시간 동안 리드 5건이 등록됐어요.
                  </p>
                </div>
              )}
              <p className="dash-sub" style={{ marginTop: 8 }}>
                두 알림은 각각 설정할 수 있습니다. <b>연동</b> 메뉴에서 <b>계정 텔레그램</b>을 켜야 발송됩니다.
              </p>
            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("sms")}>
              <SectionHead title="접수 알림 발송 (이 리드폼)" open={!collapsed.sms} onToggle={() => toggleSection("sms")} />
              {/* 권한이 없으면 켜봐야 서버가 저장 시점에 다시 꺼버린다(FormService.sanitizeSmsSettings).
                  그러면 "켰는데 안 나간다"가 되므로, 아예 잠그고 이유를 먼저 보여준다. */}
              {smsBlocked ? (
                <p className="auth-error" style={{ marginBottom: 12 }}>
                  이 계정은 <b>문자 발송 권한이 없습니다.</b> 아래 설정은 <b>운영자가 권한을 열어줘야</b> 사용할 수 있습니다.
                  필요하시면 운영자에게 문의해주세요.
                </p>
              ) : (
                <p className="dash-sub" style={{ marginBottom: 12 }}>
                  건당 비용이 발생하므로 기본은 모두 꺼져 있습니다. 발신번호·잔액·이번 달 사용량은{" "}
                  <Link to="/sms">문자 발송</Link> 메뉴에서 확인하세요.
                </p>
              )}

              <label className="fr-check">
                <input type="checkbox" disabled={smsBlocked} checked={smsMarketerEnabled} onChange={(e) => toggleSmsMarketer(e.target.checked)} /> 나(마케터)에게 접수 <b>알림톡</b> 받기
              </label>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                개인정보는 넣지 않고 <b>접수 사실·리드폼 이름·미확인 건수만</b> 카카오톡으로 보냅니다.
                본문은 카카오 심사본으로 고정이라 편집할 수 없습니다.
              </p>
              {smsMarketerEnabled && (
                <label className="field" style={{ maxWidth: 320, marginTop: 10 }}>
                  <span className="field-label">받을 번호</span>
                  <input
                    className="input"
                    disabled={smsBlocked}
                    value={smsMarketerPhone}
                    onChange={(e) => setSmsMarketerPhone(e.target.value)}
                    placeholder="비우면 내 계정 연락처"
                  />
                  <span className="dash-sub" style={{ fontSize: 12, marginTop: 4 }}>
                    내 계정 연락처가 기본으로 채워집니다. <b>이 리드폼만 다른 번호</b>로 받으려면 고쳐주세요(담당자별 운영).
                  </span>
                </label>
              )}

              <label className="fr-check" style={{ marginTop: 14 }}>
                <input type="checkbox" disabled={smsBlocked} checked={smsAdvertiserEnabled} onChange={(e) => setSmsAdvertiserEnabled(e.target.checked)} /> 광고주에게 접수 <b>알림톡</b> 보내기
              </label>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                <b>여기서 켜기만 하고, 받을 번호는 광고주가 직접 등록합니다.</b> 남의 번호를 대신 넣으면
                수신 동의 근거가 없어 신고 시 발송 채널 전체가 막힙니다.
              </p>
              {smsAdvertiserEnabled && <AdvertiserNotifyNotice status={notifyStatus} />}

              <label className="fr-check" style={{ marginTop: 14 }}>
                <input type="checkbox" disabled={smsBlocked} checked={smsLeadEnabled} onChange={(e) => setSmsLeadEnabled(e.target.checked)} /> 고객(접수자)에게 문자 보내기
              </label>
              {smsLeadEnabled && (
                <div style={{ display: "grid", gap: 12, maxWidth: 620, marginTop: 10 }}>
                  <label className="field">
                    <span className="field-label">수신 번호로 쓸 항목</span>
                    <select className="input" disabled={smsBlocked} value={smsLeadPhoneVarKey} onChange={(e) => setSmsLeadPhoneVarKey(e.target.value)}>
                      <option value="">자동 (첫 연락처 항목)</option>
                      {answerBlocks.map((b) => (
                        <option key={b.varKey as string} value={b.varKey as string}>
                          {blockLabel(b)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="field-label">문자 내용</span>
                    <textarea
                      className="input"
                      rows={5}
                      disabled={smsBlocked}
                      value={smsLeadBody}
                      onChange={(e) => setSmsLeadBody(e.target.value)}
                      placeholder={"{{f1}} 님, 접수해주셔서 감사합니다.\n빠르게 확인하여 연락드리겠습니다."}
                    />
                    <span className="dash-sub" style={{ fontSize: 12, marginTop: 4 }}>
                      {smsLeadImageId
                        ? `${smsBytes} byte · 첨부가 있어 MMS 로 전환 (건당 110원)`
                        : smsBytes <= 90
                          ? `${smsBytes}/90 byte · SMS (건당 18원)`
                          : `${smsBytes} byte · LMS 로 전환 (건당 45원)`}
                      {" — 한글은 2byte 로 계산됩니다."}
                    </span>
                  </label>

                  <div className="field">
                    <span className="field-label">첨부 이미지 (선택)</span>
                    {smsLeadImageId ? (
                      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                        {smsAttachPreview ? (
                          <img
                            src={smsAttachPreview}
                            alt="첨부 미리보기"
                            style={{ width: 96, borderRadius: 8, border: "1px solid var(--border)" }}
                          />
                        ) : (
                          <span className="dash-sub">첨부된 이미지가 있습니다.</span>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={smsBlocked}
                          onClick={() => {
                            setSmsLeadImageId("");
                            setSmsAttachPreview("");
                          }}
                        >
                          첨부 제거
                        </button>
                      </div>
                    ) : (
                      <input
                        className="input"
                        type="file"
                        accept="image/*"
                        disabled={smsAttachBusy || smsBlocked}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void onAttach(f);
                          e.target.value = "";
                        }}
                      />
                    )}
                    <span className="dash-sub" style={{ fontSize: 12, marginTop: 4 }}>
                      명함 사진을 그대로 올리면 됩니다 — <b>JPG·200KB 규격은 서버가 맞춥니다.</b>{" "}
                      첨부하면 <b>MMS(건당 110원)</b> 로 나갑니다. PDF 는 문자에 붙일 수 없습니다.
                    </span>
                  </div>
                  {answerBlocks.length > 0 && (
                    <div>
                      <span className="field-label" style={{ display: "block", marginBottom: 6 }}>
                        변수 넣기 (클릭하면 커서 위치 대신 끝에 추가됩니다)
                      </span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {answerBlocks.map((b) => (
                          <button
                            key={b.varKey as string}
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={smsBlocked}
                            onClick={() => setSmsLeadBody((prev) => `${prev}{{${b.varKey}}}`)}
                          >
                            {blockLabel(b)}
                          </button>
                        ))}
                        {/* 계산 결과 변수 — 변수키가 아니라 항목명으로 치환된다(TemplateRenderer 가 label 로도 색인한다). */}
                        {calculator?.outputLabels.map((label) => (
                          <button
                            key={label}
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={smsBlocked}
                            onClick={() => setSmsLeadBody((prev) => `${prev}{{${label}}}`)}
                          >
                            🧮 {label}
                          </button>
                        ))}
                        <button type="button" className="btn btn-ghost btn-sm" disabled={smsBlocked} onClick={() => setSmsLeadBody((prev) => `${prev}{{form.name}}`)}>
                          리드폼 이름
                        </button>
                      </div>
                      <p className="dash-sub" style={{ fontSize: 12, marginTop: 6 }}>
                        항목명을 나중에 바꿔도 문자는 그대로 동작합니다. 단 <b>항목을 삭제하면</b> 그 변수는 빈칸으로 나갑니다.
                        {calculator && <> 🧮 표시는 계산 결과입니다.</>}
                      </p>
                    </div>
                  )}
                </div>
              )}

            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("sheets")}>
              <SectionHead title="구글시트 연동 (이 리드폼)" open={!collapsed.sheets} onToggle={() => toggleSection("sheets")} />
              <label className="fr-check">
                <input type="checkbox" checked={sheetsEnabled} onChange={(e) => setSheetsEnabled(e.target.checked)} /> 이 리드폼의 리드를 구글시트로 자동 기록
              </label>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                리드폼마다 다른 시트로 보낼 수 있습니다. 시트 준비 방법(서비스 계정을 편집자로 추가)은 <Link to="/integrations">연동</Link> 메뉴 참고.
              </p>
              {sheetsEnabled && (
                <div className="form-grid" style={{ display: "grid", gap: 12, maxWidth: 620, marginTop: 8 }}>
                  <label className="field">
                    <span className="field-label">구글시트 주소</span>
                    <input
                      className="input"
                      value={sheetsSpreadsheetId}
                      onChange={(e) => setSheetsSpreadsheetId(e.target.value)}
                      onBlur={(e) => setSheetsSpreadsheetId(extractSpreadsheetId(e.target.value))}
                      placeholder="https://docs.google.com/spreadsheets/d/... (주소 그대로 붙여넣기)"
                    />
                    <span className="dash-sub" style={{ fontSize: 12, marginTop: 4 }}>
                      주소를 붙여넣으면 시트 ID 만 저장됩니다. 그 시트의 <b>공유</b>에 <Link to="/integrations">연동</Link> 메뉴의 서비스 계정 이메일이 <b>편집자</b>로 추가돼 있어야 합니다.
                    </span>
                  </label>
                  <label className="field">
                    <span className="field-label">탭 이름 (선택)</span>
                    <input
                      className="input"
                      value={sheetsTabName}
                      onChange={(e) => setSheetsTabName(e.target.value)}
                      placeholder="비우면 맨 앞 탭에 기록"
                    />
                  </label>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    {/*
                      시트로 이동 — 저장된 ID 가 아니라 지금 입력칸의 값으로 연다.
                      저장 전에도 "이 시트가 맞나"를 바로 확인할 수 있어야 한다(오타·다른 시트 붙여넣기 방지).
                    */}
                    {extractSpreadsheetId(sheetsSpreadsheetId) && (
                      <a
                        className="btn btn-ghost btn-sm"
                        href={`https://docs.google.com/spreadsheets/d/${extractSpreadsheetId(sheetsSpreadsheetId)}/edit`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        시트로 이동 ↗
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={onTestSheets}
                      disabled={isNew || sheetTesting}
                      title={isNew ? "먼저 저장하세요" : ""}
                    >
                      {sheetTesting ? "테스트 중…" : "시트 테스트 발송"}
                    </button>
                    {isNew && <span className="dash-sub" style={{ fontSize: 12 }}>저장 후 테스트할 수 있어요.</span>}
                    {sheetTest && (
                      <span className={`badge ${sheetTest.ok ? "b-normal" : "b-bad"}`} style={{ maxWidth: 420 }}>
                        {sheetTest.text}
                      </span>
                    )}
                  </div>
                  <span className="dash-sub" style={{ fontSize: 12 }}>
                    ※ 방금 바꾼 주소/탭으로 테스트하려면 <b>먼저 저장</b>하세요(테스트는 저장된 값 기준).
                  </span>
                </div>
              )}
            </div>

            <WebhookLeadPanel formId={id ? Number(id) : null} isNew={isNew} />

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("outboundWebhook")}>
              <SectionHead title="외부 API 전달 (아웃바운드)" open={!collapsed.outboundWebhook} onToggle={() => toggleSection("outboundWebhook")} />
              <label className="fr-check">
                <input
                  type="checkbox"
                  checked={outboundWebhookEnabled}
                  onChange={(e) => setOutboundWebhookEnabled(e.target.checked)}
                /> 리드가 접수되면 외부 URL 로 자동 전달
              </label>
              <p className="dash-sub" style={{ marginTop: 6 }}>
                타사 DB 수집 시스템 등으로 리드를 즉시 GET/POST 호출해 전달합니다. 위 "웹훅 수신"과는 반대 방향입니다.
              </p>
              {outboundWebhookEnabled && (
                <div style={{ display: "grid", gap: 12, maxWidth: 640, marginTop: 8 }}>
                  <label className="field">
                    <span className="field-label">전달 URL</span>
                    <input
                      className="input"
                      value={outboundWebhookUrl}
                      onChange={(e) => setOutboundWebhookUrl(e.target.value)}
                      placeholder="https://example.com/receive.php"
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">전송 방식</span>
                    <select
                      className="input"
                      style={{ maxWidth: 160 }}
                      value={outboundWebhookMethod}
                      onChange={(e) => setOutboundWebhookMethod(e.target.value as "GET" | "POST")}
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                    </select>
                  </label>
                  <div>
                    <span className="field-label">전달 파라미터</span>
                    {outboundWebhookParams.map((p, i) => (
                      <div className="block-row" key={i} style={{ marginTop: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                        <input
                          className="input"
                          style={{ maxWidth: 140 }}
                          placeholder="파라미터명 (예: name)"
                          value={p.name}
                          onChange={(e) => patchOutboundParam(i, { name: e.target.value })}
                        />
                        <select
                          className="input"
                          style={{ maxWidth: 130 }}
                          value={p.source}
                          onChange={(e) => {
                            const source = e.target.value as OutboundWebhookParam["source"];
                            patchOutboundParam(i, {
                              source, digitsOnly: false, value: "",
                              name: source === "uniqueKey" && !p.name.trim() ? "unique_key" : p.name,
                            });
                          }}
                        >
                          <option value="fixed">고정값</option>
                          <option value="answer">답변 항목</option>
                          <option value="builtin">시스템 값</option>
                          <option value="uniqueKey">고유 키 생성</option>
                        </select>
                        {p.source === "answer" ? (
                          <select
                            className="input"
                            style={{ flex: 1, minWidth: 140 }}
                            value={p.varKey ?? ""}
                            onChange={(e) => patchOutboundParam(i, { varKey: e.target.value, part: undefined, rowLabel: undefined })}
                          >
                            <option value="">항목 선택…</option>
                            {answerBlocks.map((b) => (
                              <option key={b.varKey as string} value={b.varKey as string}>{blockLabel(b)}</option>
                            ))}
                          </select>
                        ) : p.source === "builtin" ? (
                          <select
                            className="input"
                            style={{ flex: 1, minWidth: 140 }}
                            value={p.value}
                            onChange={(e) => patchOutboundParam(i, { value: e.target.value })}
                          >
                            <option value="">선택…</option>
                            <option value="ip">접속 IP</option>
                            <option value="leadId">리드 번호</option>
                            <option value="submittedAt">접수 시각</option>
                            <option value="formName">리드폼 이름</option>
                            <option value="userAgent">User-Agent(브라우저 정보)</option>
                            <option value="referer">유입 경로(Referer)</option>
                            <option value="landingUrl">랜딩 URL (랜딩 번호 포함)</option>
                          </select>
                        ) : p.source === "uniqueKey" ? (
                          <KeyOptions param={p} patch={(change) => patchOutboundParam(i, change)} />
                        ) : (
                          <input
                            className="input"
                            style={{ flex: 1, minWidth: 140 }}
                            placeholder="고정값"
                            value={p.value}
                            onChange={(e) => patchOutboundParam(i, { value: e.target.value })}
                          />
                        )}
                        <button className="btn btn-ghost btn-sm danger" onClick={() => removeOutboundParam(i)}>삭제</button>
                        {p.source === "answer" && outboundPartOptions(p.varKey) && (
                          <label className="dash-sub" style={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: -2 }}>
                            보내는 방식
                            <select
                              className="input"
                              style={{ maxWidth: 320, fontSize: 12, padding: "4px 8px" }}
                              value={p.part ?? ""}
                              onChange={(e) => {
                                const opt = outboundPartOptions(p.varKey)?.find((o) => o.value === e.target.value);
                                const tpl = e.target.value === "tpl";
                                patchOutboundParam(i, {
                                  part: e.target.value || undefined,
                                  rowLabel: opt?.rowLabel,
                                  addrTemplate: tpl ? p.addrTemplate || (isAddressDetailVarKey(p.varKey) ? "{우편번호} {도로명} {상세주소}" : "{우편번호} {도로명}") : undefined,
                                });
                              }}
                            >
                              {outboundPartOptions(p.varKey)!.map((o) => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                          </label>
                        )}
                        {p.source === "answer" && p.part === "tpl" && (
                          <AddressTemplateField
                            value={p.addrTemplate ?? ""}
                            withDetail={isAddressDetailVarKey(p.varKey)}
                            onChange={(v) => patchOutboundParam(i, { addrTemplate: v })}
                          />
                        )}
                        {p.source === "answer" && (isTelVarKey(p.varKey) || p.digitsOnly) && (
                          <label className="dash-sub" style={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 4, fontSize: 12, marginTop: -2 }}>
                            <input
                              type="checkbox"
                              checked={p.digitsOnly === true}
                              onChange={(e) => patchOutboundParam(i, { digitsOnly: e.target.checked })}
                            />
                            숫자만 보내기(하이픈 제거, 예: 01012345678)
                          </label>
                        )}
                      </div>
                    ))}
                    <div className="add-block-row">
                      <button className="btn btn-ghost btn-sm" onClick={addOutboundParam}>+ 파라미터 추가</button>
                    </div>
                  </div>
                  {outboundWebhookUrl && outboundWebhookParams.some((p) => p.name.trim()) && (
                    <span className="dash-sub" style={{ fontSize: 12, wordBreak: "break-all" }}>
                      예시({outboundWebhookMethod}): {outboundWebhookUrl}
                      {outboundWebhookMethod === "GET"
                        ? `?${outboundWebhookParams.filter((p) => p.name.trim()).map((p) => `${p.name}=...`).join("&")}`
                        : " (파라미터는 POST 본문으로 전송)"}
                    </span>
                  )}
                  <span className="dash-sub" style={{ fontSize: 12 }}>
                    실제 전송 결과(성공/실패·응답값)는 각 리드 상세에서 확인하고 재시도할 수 있습니다.
                  </span>
                  {!isNew && id && <OutboundUnsentPanel formId={Number(id)} />}
                </div>
              )}
            </div>

            <div className="card card-pad" style={{ marginTop: 16 }} {...sec("pixels")}>
              <SectionHead title="광고 픽셀 (선택)" open={!collapsed.pixels} onToggle={() => toggleSection("pixels")} />
              <PixelFields value={tracking} onChange={setTracking} />
            </div>
          </div>

          <div className="preview-panel">
            <div className="card-h">미리보기</div>
            <div className="preview-frame">
              <FormRenderer form={formData} />
            </div>
            {/* 계산기 폼은 접수 후 '완료 안내' 대신 계산 결과가 나온다 — 미리보기도 그걸 보여준다. */}
            <div className="card-h" style={{ marginTop: 18 }}>
              {calculator?.resultBeforeContact ? "진단 결과 (연락처 입력 위에 표시)" : calculator && !calculator.noResult ? "접수 후 결과 화면" : "완료 화면"}
            </div>
            <div className="preview-frame">
              {calculator && !calculator.noResult ? (
                <div className="calc-result-screen">
                  <CalcResultView
                    view={calculator.run(calculator.sampleInput)}
                    disclaimer={calculator.disclaimer}
                    accentColor={accentColor}
                  />
                  <CalcFollowUp text={calculator.followUp} />
                </div>
              ) : (
                <CompletionView config={formData.successConfig} accent={accentColor} />
              )}
            </div>
            {calculator && !calculator.noResult && (
              <p className="dash-sub" style={{ fontSize: 12, marginTop: 6 }}>
                * 예시 값으로 그린 화면입니다. 실제 숫자는 방문자가 입력한 답변으로 계산됩니다.
              </p>
            )}
            {/* 결과 우선 계산기는 결과가 연락처 입력 위에 나오고, 접수 뒤엔 완료 화면 + 후속 안내가 나온다. */}
            {calculator?.resultBeforeContact && (
              <>
                <div className="card-h" style={{ marginTop: 18 }}>접수 후 완료 화면</div>
                <div className="preview-frame">
                  <div className="calc-result-screen">
                    <CompletionView config={formData.successConfig} accent={accentColor} />
                    <CalcFollowUp text={calculator.followUp} />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function swap<T>(arr: T[], i: number, j: number): T[] {
  if (j < 0 || j >= arr.length) return arr;
  const next = [...arr];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

function blockTypeLabel(t: BlockType): string {
  return { FIELD: "입력 항목", IMAGE: "이미지", HTML: "HTML", TEXT: "텍스트", DIVIDER: "구분선", SPACER: "여백", CHOICE: "선택지", CALC: "계산기" }[t];
}

const COLOR_PRESETS = ["#12b886", "#3a43c0", "#f04452", "#f5a524", "#0ea5e9", "#14172a"];

/** styleConfig 에서 제출 버튼 꾸밈 키(btn*)만 골라낸다 — 색(buttonColor·accentColor)은 따로 관리. */
function pickSubmitDeco(sc: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sc ?? {})) if (k.startsWith("btn") && v !== undefined && v !== null) out[k] = v;
  return out;
}

/** 색상 선택 — 프리셋 스와치 + 커스텀 hex. */
function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="color-field">
      <label className="mini-label">{label}</label>
      <div className="color-row">
        <div className="swatches">
          {COLOR_PRESETS.map((c) => (
            <button
              key={c}
              type="button"
              className={`swatch-btn ${value.toLowerCase() === c ? "on" : ""}`}
              style={{ background: c }}
              onClick={() => onChange(c)}
              aria-label={c}
            />
          ))}
        </div>
        <input type="color" className="color-input" value={value} onChange={(e) => onChange(e.target.value)} />
        <input
          className="input hex-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  );
}

/**
 * 텍스트 블록 꾸밈 — 효과(반짝임·확대 등) + 글자 크기·굵게·정렬·글자색·배경.
 * 입력폼 안 CTA 문구를 눈에 띄게 하는 용도. 값은 block.content 에 저장(FormTextBlock 이 해석).
 */
function TextStyleFields({ block, onContent }: { block: FormBlock; onContent: (p: Record<string, unknown>) => void }) {
  const st = resolveTextBlockStyle(block.content);
  return (
    <>
      <div className="block-row">
        <div className="field" style={{ flex: 1 }}>
          <label>효과</label>
          <select className="input" value={st.effect} onChange={(e) => onContent({ effect: e.target.value })}>
            {TEXT_EFFECTS.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label>글자 크기</label>
          <select className="input" value={st.size} onChange={(e) => onContent({ size: e.target.value })}>
            {TEXT_SIZES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="block-row">
        <label className="fr-check">
          <input type="checkbox" checked={st.bold} onChange={(e) => onContent({ bold: e.target.checked })} /> 굵게
        </label>
        <label className="fr-check">
          <input type="checkbox" checked={st.align === "center"} onChange={(e) => onContent({ align: e.target.checked ? "center" : "left" })} /> 가운데 정렬
        </label>
      </div>
      <OptionalColorField label="글자색" emptyLabel="기본" value={(block.content?.color as string) ?? ""} onChange={(v) => onContent({ color: v })} />
      <OptionalColorField label="배경 박스" emptyLabel="없음" value={(block.content?.bg as string) ?? ""} onChange={(v) => onContent({ bg: v })} />
    </>
  );
}

/**
 * 외부 API 전달 — 주소 항목을 우편번호·도로명·지번 등으로 직접 조합하는 형식 입력.
 * 자리표시자 버튼을 누르면 끝에 덧붙인다. 실제 치환은 백엔드 OutboundWebhookService.addressTemplateValue.
 */
function AddressTemplateField({ value, withDetail, onChange }: { value: string; withDetail: boolean; onChange: (v: string) => void }) {
  const tokens = ADDRESS_TOKENS.filter((t) => withDetail || t.token !== "{상세주소}");
  const sample: Record<string, string> = {
    "{우편번호}": "06234",
    "{도로명}": "서울 강남구 테헤란로 123",
    "{지번}": "서울 강남구 역삼동 737",
    "{상세주소}": "101동 202호",
    "{건물명}": "래미안",
    "{법정동}": "역삼동",
  };
  const preview = tokens.reduce((out, t) => out.split(t.token).join(sample[t.token]), value).replace(/[ \t]+/g, " ").trim();
  return (
    <div style={{ flexBasis: "100%", display: "flex", flexDirection: "column", gap: 6, marginTop: -2 }}>
      <input
        className="input"
        style={{ fontSize: 13 }}
        placeholder="예: {우편번호} {지번} {상세주소}"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
      />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {tokens.map((t) => (
          <button
            key={t.token}
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ fontSize: 12, padding: "2px 8px" }}
            title={t.label}
            onClick={() => onChange(value && !value.endsWith(" ") ? `${value} ${t.token}` : `${value}${t.token}`)}
          >
            {t.token}
          </button>
        ))}
      </div>
      <span className="dash-sub" style={{ fontSize: 12 }}>
        보내는 값 예시: <code>{preview || "(비어 있음)"}</code>
        {" "}— 지번이 없는 신축 등은 해당 자리가 비어서 빠진다.
      </span>
    </div>
  );
}

/** 빈 값(기본/없음)을 고를 수 있는 색상 선택 — 텍스트 블록 글자색·배경용. */
function OptionalColorField({
  label,
  emptyLabel,
  value,
  onChange,
}: {
  label: string;
  emptyLabel: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="color-field">
      <label className="mini-label">{label}</label>
      <div className="color-row">
        <div className="swatches">
          <button
            type="button"
            className={`swatch-btn ${value === "" ? "on" : ""}`}
            style={{ background: "#fff", border: "1px dashed var(--border)" }}
            onClick={() => onChange("")}
            title={emptyLabel}
            aria-label={emptyLabel}
          />
          {COLOR_PRESETS.map((c) => (
            <button
              key={c}
              type="button"
              className={`swatch-btn ${value.toLowerCase() === c ? "on" : ""}`}
              style={{ background: c }}
              onClick={() => onChange(c)}
              aria-label={c}
            />
          ))}
        </div>
        <input type="color" className="color-input" value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : "#ffffff"} onChange={(e) => onChange(e.target.value)} />
        <input
          className="input hex-input"
          value={value}
          placeholder={`#rrggbb (${emptyLabel})`}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  );
}

/** 항목별 중복 방지 설정: 중복 허용 여부 + 유효 기간(일). block.options 에 저장. */
function DedupField({ block, onPatch }: { block: FormBlock; onPatch: (p: Partial<FormBlock>) => void }) {
  const allow = block.options?.allowDuplicate !== false; // 기본 허용
  const dedupDays = Number(block.options?.dedupDays) || 0;
  function patchOpt(patch: Record<string, unknown>) {
    onPatch({ options: { ...(block.options ?? {}), ...patch } });
  }
  return (
    <div className="select-choices">
      <div className="dedup-row">
        <label className="fr-check">
          <input type="checkbox" checked={allow} onChange={(e) => patchOpt({ allowDuplicate: e.target.checked })} /> 중복 허용
        </label>
        {!allow && (
          <div className="dedup-days">
            <span className="dedup-days-label">중복 방지</span>
            <input className="input dedup-days-input" type="number" min={0} value={dedupDays}
              onChange={(e) => patchOpt({ dedupDays: Number(e.target.value) || 0 })} />
            <span className="dedup-days-label">일 (0=전체)</span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 기본형 항목 유형 변경. '라디오 묶음'으로 처음 바꾸면 질문 1개 + 선택지(미선택·필요·불필요, 기본 '미선택')를
 * 채워 둔다 — 가장 흔한 모양이라 바로 질문만 고쳐 쓰면 되게.
 */
function fieldTypePatch(block: FormBlock, fieldType: string): Partial<FormBlock> {
  if (fieldType !== "radio_group") return { fieldType };
  const opts = block.options ?? {};
  const hasChoices = ((opts.choices as string[] | undefined) ?? []).length > 0;
  return {
    fieldType,
    options: {
      ...opts,
      rows: groupRows(block).length ? groupRows(block) : ["질문 1"],
      ...(hasChoices ? {} : { choices: [...GROUP_DEFAULT_CHOICES], saveValues: [], defaultIndex: 0 }),
    },
  };
}

/** 스텝형 답변 방식 변경 — '라디오 묶음'으로 처음 바꾸면 기본형과 같은 모양으로 채워 둔다. */
function answerTypePatch(s: StepData, answerType: string): Partial<StepData> {
  if (answerType !== "radio_group") return { answerType };
  const untouched = s.options.length === 0 || (s.options.length === 1 && s.options[0].label === "선택지 1");
  return {
    answerType,
    rows: s.rows?.length ? s.rows : ["질문 1"],
    ...(untouched ? { options: GROUP_DEFAULT_CHOICES.map((label) => ({ label, desc: "" })), defaultIndex: 0 } : {}),
  };
}

function isAddressType(t: string | null | undefined): boolean {
  return t === "address" || t === "address_detail";
}

type FieldExtraValues = {
  defaultText?: string;
  minDate?: string;
  maxDate?: string;
  minNumber?: string;
  maxNumber?: string;
  jibun?: boolean;
  multiple?: boolean;
  layout?: string;
};

/**
 * 유형별 추가 설정 — 기본형 항목(options)·스텝형 질문(content) 이 함께 쓴다.
 *  - 날짜: 선택 가능한 최소·최대 날짜(고정 날짜 또는 오늘 기준 N일 후). 사용자 지시 2026-10-15.
 *  - 숫자: 입력 가능한 최소·최대값(비면 제한 없음). 사용자 지시 2026-10-26.
 *  - 주소: 지번 주소로 저장. 사용자 지시 2026-10-15.
 *  - 버튼 선택: 단일/다중 · 가로/세로 정렬. 사용자 지시 2026-10-31.
 */
function FieldTypeExtras({ type, values, onChange }: { type: string; values: FieldExtraValues; onChange: (p: FieldExtraValues) => void }) {
  if (type === "text" || type === "textarea") {
    const value = values.defaultText ?? "";
    const update = (text: string) => onChange({ defaultText: text || undefined });
    return (
      <div className="field">
        <label>기본값(선택)</label>
        {type === "textarea" ? (
          <textarea className="input" aria-label="기본값" rows={3} value={value} onChange={(e) => update(e.target.value)} />
        ) : (
          <input className="input" aria-label="기본값" value={value.replace(/[\r\n]+/g, " ")} onChange={(e) => update(e.target.value)} />
        )}
        <span className="field-optional">입력란에 미리 채워집니다. 방문자가 수정하지 않으면 이 값으로 접수됩니다.</span>
      </div>
    );
  }
  if (type === "button_choice") {
    const layout = buttonChoiceLayout(values.layout);
    return (
      <div className="block-row" style={{ flexWrap: "wrap", marginTop: 10 }}>
        <div className="field" style={{ flex: 1, minWidth: 160 }}>
          <label>선택 방식</label>
          <select className="input" value={values.multiple ? "multi" : "single"} onChange={(e) => onChange({ multiple: e.target.value === "multi" })}>
            <option value="single">단일 선택 (하나만)</option>
            <option value="multi">다중 선택 (여러 개)</option>
          </select>
        </div>
        <div className="field" style={{ flex: 1, minWidth: 160 }}>
          <label>정렬</label>
          <select className="input" value={layout} onChange={(e) => onChange({ layout: e.target.value })}>
            <option value="horizontal">가로 정렬 (3개=한 줄 · 5개=3/2 · 7개=3/2/2)</option>
            <option value="vertical">세로 정렬 (한 줄에 하나)</option>
          </select>
        </div>
      </div>
    );
  }
  if (type === "date") {
    return (
      <div className="block-row" style={{ flexWrap: "wrap" }}>
        <BlockedDaysEditor minDate={values.minDate ?? ""} onChange={(v) => onChange({ minDate: v })} />
        <DateBoundEditor label="선택 가능한 최소 날짜" value={values.minDate ?? ""} onChange={(v) => onChange({ minDate: v })} />
        <DateBoundEditor label="선택 가능한 최대 날짜" value={values.maxDate ?? ""} onChange={(v) => onChange({ maxDate: v })} />
      </div>
    );
  }
  if (type === "number") {
    const min = values.minNumber ?? "";
    const max = values.maxNumber ?? "";
    const reversed = min !== "" && max !== "" && Number(min) > Number(max);
    return (
      <>
        <div className="block-row" style={{ flexWrap: "wrap" }}>
          <div className="field" style={{ flex: 1, minWidth: 160 }}>
            <label>최소값(선택)</label>
            <input className="input" type="number" placeholder="제한 없음" value={min} onChange={(e) => onChange({ minNumber: e.target.value })} />
          </div>
          <div className="field" style={{ flex: 1, minWidth: 160 }}>
            <label>최대값(선택)</label>
            <input className="input" type="number" placeholder="제한 없음" value={max} onChange={(e) => onChange({ maxNumber: e.target.value })} />
          </div>
        </div>
        {reversed && <p className="field-optional" style={{ color: "#c0202d", marginTop: -4 }}>최소값이 최대값보다 큽니다 — 어떤 값도 입력할 수 없게 됩니다.</p>}
      </>
    );
  }
  if (isAddressType(type)) {
    return (
      <label className="fr-check" style={{ marginBottom: 10 }}>
        <input type="checkbox" checked={values.jibun === true} onChange={(e) => onChange({ jibun: e.target.checked })} /> 지번 주소로 저장
        <span className="field-optional" style={{ marginLeft: 6 }}>방문자가 도로명 주소를 골라도 지번 주소로 저장됩니다.</span>
      </label>
    );
  }
  return null;
}

/**
 * 지난 날짜·오늘·내일 선택 불가 체크박스(사용자 지시 2026-11-09). 최소 날짜(오늘 기준) 값을 바꾸는 바로가기라
 * 아래 '최소 날짜' 칸과 항상 같이 움직인다. 달력은 범위로만 막을 수 있어 뒤 날짜를 막으면 앞 날짜도 막힌다.
 */
function BlockedDaysEditor({ minDate, onChange }: { minDate: string; onChange: (v: string) => void }) {
  const blocked = blockedDays(minDate);
  const items = [
    { day: "past", label: "지난 날짜 선택 불가" },
    { day: "today", label: "오늘 선택 불가" },
    { day: "tomorrow", label: "내일 선택 불가" },
  ] as const;
  return (
    <div className="field" style={{ flexBasis: "100%" }}>
      <label>선택 불가 날짜</label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
        {items.map((it) => (
          <label key={it.day} className="fr-check">
            <input type="checkbox" checked={blocked[it.day]} onChange={(e) => onChange(minDateAfterToggle(minDate, it.day, e.target.checked))} /> {it.label}
          </label>
        ))}
      </div>
      <span className="field-optional" style={{ marginTop: 4 }}>
        달력은 이어진 기간만 막을 수 있어서, 오늘을 막으면 지난 날짜도, 내일을 막으면 오늘·지난 날짜도 함께 막힙니다.
      </span>
    </div>
  );
}

/** 날짜 범위 한쪽 — 제한 없음 / 특정 날짜 / 오늘부터 N일 후. 값 형식은 public-ui resolveDateBound 참고. */
function DateBoundEditor({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const mode = !value ? "none" : isRelativeDateBound(value) ? "relative" : "fixed";
  const days = mode === "relative" ? Number(value) : 0;
  return (
    <div className="field" style={{ flex: 1, minWidth: 220 }}>
      <label>{label}</label>
      <select
        className="input"
        value={mode}
        // 특정 날짜를 고르면 일단 오늘로 채운다(빈 값은 '제한 없음'과 구분이 안 된다).
        onChange={(e) => onChange(e.target.value === "none" ? "" : e.target.value === "relative" ? "+0" : resolveDateBound("+0")!)}
      >
        <option value="none">제한 없음</option>
        <option value="fixed">특정 날짜</option>
        <option value="relative">오늘 기준</option>
      </select>
      {mode === "fixed" && (
        <input className="input" type="date" style={{ marginTop: 6 }} value={value} onChange={(e) => onChange(e.target.value || resolveDateBound("+0")!)} aria-label={`${label} (날짜)`} />
      )}
      {mode === "relative" && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6 }}>
          <span>오늘부터</span>
          <input
            className="input"
            type="number"
            style={{ maxWidth: 90 }}
            value={days}
            onChange={(e) => {
              const n = Math.trunc(Number(e.target.value) || 0);
              onChange(n < 0 ? String(n) : `+${n}`);
            }}
            aria-label={`${label} (오늘부터 며칠)`}
          />
          <span>일 후</span>
        </div>
      )}
      {mode === "relative" && <span className="field-optional" style={{ marginTop: 4 }}>0 = 오늘, 1 = 내일. 매일 자동으로 맞춰집니다.</span>}
    </div>
  );
}

/** '라디오 묶음'의 질문 목록 편집 — 질문마다 아래 선택지 중 하나를 고르게 된다. */
function GroupRowsEditor({ rows, onChange }: { rows: string[]; onChange: (rows: string[]) => void }) {
  return (
    <>
      <label className="mini-label">질문 목록</label>
      {rows.map((r, i) => (
        <div className="opt-row" key={i}>
          <input
            className="input"
            placeholder={`질문 ${i + 1} (예: 입주청소 필요 여부)`}
            value={r}
            onChange={(e) => onChange(rows.map((x, idx) => (idx === i ? e.target.value : x)))}
          />
          <button className="btn btn-ghost btn-sm danger" type="button" onClick={() => onChange(rows.filter((_, idx) => idx !== i))}>×</button>
        </div>
      ))}
      <button className="btn btn-ghost btn-sm" type="button" onClick={() => onChange([...rows, ""])}>+ 질문</button>
      <span className="field-optional" style={{ display: "block", margin: "4px 0 12px" }}>
        질문마다 아래 선택지 중 하나를 고릅니다. 리드에는 "질문: 답 / 질문: 답" 으로 한 칸에 저장됩니다.
      </span>
    </>
  );
}

/** 선택박스·라디오·체크박스 필드의 선택지 목록 편집. block.options.choices(string[]) 에 저장. */
function SelectChoicesEditor({ block, onPatch }: { block: FormBlock; onPatch: (p: Partial<FormBlock>) => void }) {
  const choices = ((block.options?.choices as string[]) ?? []);
  /** 선택지별 DB 저장값 — choices 와 같은 순서. 비면 선택지 그대로 저장된다. */
  const saveValues = choices.map((_, i) => ((block.options?.saveValues as string[] | undefined) ?? [])[i] ?? "");
  const defaultIndex = typeof block.options?.defaultIndex === "number" ? (block.options.defaultIndex as number) : null;
  function setChoices(next: string[], nextSave: string[] = saveValues) {
    onPatch({ options: { ...(block.options ?? {}), choices: next, saveValues: nextSave } });
  }
  function setDefaultIndex(next: number | null) {
    onPatch({ options: { ...(block.options ?? {}), defaultIndex: next } });
  }
  return (
    <div className="select-choices">
      <label className="mini-label">선택지 목록</label>
      {choices.map((c, i) => (
        <div className="opt-row" key={i}>
          <input
            className="input"
            placeholder={`선택지 ${i + 1}`}
            value={c}
            onChange={(e) => setChoices(choices.map((x, idx) => (idx === i ? e.target.value : x)))}
          />
          <input
            className="input"
            placeholder="DB 저장값(선택)"
            title="방문자에게는 선택지가 보이고, 리드(DB)에는 이 값이 저장됩니다. 비우면 선택지 그대로 저장됩니다."
            value={saveValues[i]}
            onChange={(e) => setChoices(choices, saveValues.map((x, idx) => (idx === i ? e.target.value : x)))}
          />
          <button
            className="btn btn-ghost btn-sm danger"
            type="button"
            onClick={() => setChoices(choices.filter((_, idx) => idx !== i), saveValues.filter((_, idx) => idx !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <button className="btn btn-ghost btn-sm" type="button" onClick={() => setChoices([...choices, ""], [...saveValues, ""])}>+ 선택지</button>
      <span className="field-optional" style={{ display: "block", marginTop: 4 }}>
        'DB 저장값'을 넣으면 방문자에게는 선택지가 보이고, 리드에는 저장값이 기록됩니다.
      </span>
      <div className="field" style={{ marginTop: 10, marginBottom: 0 }}>
        <label>기본 선택</label>
        <select
          className="input"
          value={defaultIndex ?? ""}
          onChange={(e) => setDefaultIndex(e.target.value === "" ? null : Number(e.target.value))}
        >
          <option value="">없음 (미리 선택하지 않음)</option>
          {choices.map((c, i) => (
            <option key={i} value={i}>{c || `선택지 ${i + 1}`}</option>
          ))}
        </select>
        <span className="field-optional" style={{ marginTop: 4 }}>
          방문자에게 미리 선택된 상태로 보입니다. 그대로 두면 그 값으로 접수됩니다.
        </span>
      </div>
    </div>
  );
}

function BlockFields({
  block,
  onPatch,
  onContent,
}: {
  block: FormBlock;
  onPatch: (p: Partial<FormBlock>) => void;
  onContent: (p: Record<string, unknown>) => void;
}) {
  switch (block.blockType) {
    case "FIELD":
      return (
        <div className="block-fields">
          <div className="field">
            <label>항목 이름</label>
            <input className="input" value={block.label ?? ""} onChange={(e) => onPatch({ label: e.target.value })} />
          </div>
          <div className="block-row">
            <div className="field" style={{ flex: 1 }}>
              <label>유형</label>
              <select className="input" value={block.fieldType ?? "text"} onChange={(e) => onPatch(fieldTypePatch(block, e.target.value))}>
                {INPUT_FIELD_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </div>
            <label className="fr-check" style={{ alignSelf: "flex-end", paddingBottom: 10 }}>
              <input type="checkbox" checked={Boolean(block.required)} onChange={(e) => onPatch({ required: e.target.checked })} /> 필수
            </label>
          </div>
          {/* 라디오·체크박스는 입력칸이 없어 플레이스홀더를 보여줄 자리가 없다. */}
          {block.fieldType !== "radio" && block.fieldType !== "checkbox" && block.fieldType !== "radio_group" && block.fieldType !== "button_choice" && (
            <div className="field">
              <label>플레이스홀더</label>
              <input className="input" value={block.placeholder ?? ""} onChange={(e) => onPatch({ placeholder: e.target.value })} />
            </div>
          )}
          <div className="field">
            <label>설명(선택)</label>
            <input className="input" value={(block.content?.description as string) ?? ""} onChange={(e) => onContent({ description: e.target.value })} />
            <div className="field" style={{ marginTop: 6, marginBottom: 0, maxWidth: 220 }}>
              <label>강조</label>
              <select
                className="input"
                value={descEmphasisLevel(block.content?.descriptionEmphasis)}
                onChange={(e) => onContent({ descriptionEmphasis: e.target.value })}
              >
                <option value="none">강조 없음</option>
                <option value="bold">1단계 (굵게)</option>
                <option value="red">2단계 (빨간 글씨)</option>
                <option value="redbold">3단계 (빨간 굵게)</option>
              </select>
            </div>
          </div>
          {block.fieldType === "radio_group" && (
            <div className="select-choices">
              <GroupRowsEditor
                rows={groupRows(block)}
                onChange={(rows) => onPatch({ options: { ...(block.options ?? {}), rows } })}
              />
            </div>
          )}
          {OPTION_FIELD_TYPES.includes(block.fieldType ?? "") && <SelectChoicesEditor block={block} onPatch={onPatch} />}
          <FieldTypeExtras
            type={block.fieldType ?? "text"}
            values={{
              defaultText: block.options?.defaultText as string | undefined,
              minDate: block.options?.minDate as string | undefined,
              maxDate: block.options?.maxDate as string | undefined,
              minNumber: block.options?.minNumber as string | undefined,
              maxNumber: block.options?.maxNumber as string | undefined,
              jibun: block.options?.jibun === true,
              multiple: block.options?.multiple === true,
              layout: block.options?.layout as string | undefined,
            }}
            onChange={(p) => onPatch({ options: { ...(block.options ?? {}), ...p } })}
          />
          <DedupField block={block} onPatch={onPatch} />
        </div>
      );
    case "IMAGE":
      return (
        <ImageUploadField
          url={(block.content?.url as string) ?? ""}
          alt={(block.content?.alt as string) ?? ""}
          onChange={onContent}
        />
      );
    case "HTML": {
      const curHtml = (block.content?.html as string) ?? "";
      return (
        <div className="field">
          <label>HTML</label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <HtmlComponentPicker onInsert={(h) => onContent({ html: curHtml.trim() ? `${curHtml}\n${h}` : h })} />
            <HtmlImageUploadButton type="form" onInsert={(h) => onContent({ html: curHtml.trim() ? `${curHtml}\n${h}` : h })} />
          </div>
          <textarea className="input" rows={3} value={curHtml} onChange={(e) => onContent({ html: e.target.value })} />
        </div>
      );
    }
    case "TEXT":
      return (
        <div className="block-fields">
          <div className="field">
            <label>텍스트</label>
            <textarea className="input" rows={2} value={(block.content?.text as string) ?? ""} onChange={(e) => onContent({ text: e.target.value })} />
          </div>
          <TextStyleFields block={block} onContent={onContent} />
        </div>
      );
    default:
      return <p className="dash-sub" style={{ margin: 0 }}>추가 설정 없음</p>;
  }
}

function KeyOptions({ param, patch }: {
  param: OutboundWebhookParam;
  patch: (change: Partial<OutboundWebhookParam>) => void;
}) {
  const format = param.timeFormat ?? "full";
  const digits = param.ipDigits ?? 6;
  const ip = param.suffix !== "leadId";
  const prefix = { full: "20261216103045", short: "261216103045", date: "20261216", none: "" }[format];
  const example = prefix + (ip ? "19216828108".padStart(12, "0").slice(-digits) : "12345");
  return (
    <div style={{ flex: "1 1 280px", display: "grid", gap: 6 }}>
      <select className="input" aria-label="접수 시각 형식" value={format}
        onChange={(e) => patch({ timeFormat: e.target.value as OutboundWebhookParam["timeFormat"] })}>
        <option value="full">접수 일시 · YYYYMMDDhhmmss (한국 시간)</option>
        <option value="short">접수 일시 · YYMMDDhhmmss (한국 시간)</option>
        <option value="date">접수 날짜 · YYYYMMDD (한국 시간)</option>
        <option value="none">접수 시각 제외</option>
      </select>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <select className="input" aria-label="키 뒷부분" style={{ flex: "1 1 130px" }} value={param.suffix ?? "ip"}
          onChange={(e) => patch({ suffix: e.target.value as OutboundWebhookParam["suffix"] })}>
          <option value="ip">접속 IP 끝 숫자</option>
          <option value="leadId">리드 번호</option>
        </select>
        {ip && <select className="input" aria-label="IP 자릿수" style={{ flex: "1 1 90px" }} value={digits}
          onChange={(e) => patch({ ipDigits: Number(e.target.value) })}>
          {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}자리</option>)}
        </select>}
      </div>
      <small>예시 <code>{example}</code> {ip ? `(${example.length}자리)` : "(리드 번호에 따라 길이 변동)"}</small>
      {ip && <small className="dash-sub">IP에서 숫자만 남기고 부족한 앞자리는 0으로 채웁니다. 같은 시각에 IP 끝자리가 같으면 키가 겹칠 수 있습니다.</small>}
    </div>
  );
}
