import { choiceAsField, groupRows, type FormBlock, type LeadAnswer } from "@leadpot/public-ui";
import { fieldBlockError } from "@leadpot/public-ui/src/lib/fieldTypes";
import { buildAnswerColumns } from "./answerColumns";
import { outboundEnabledForMode } from "./outboundRouting";

export function transferOutboundAvailable(config?: Record<string, unknown> | null): boolean {
  return outboundEnabledForMode(config) && (config?.outboundMode === "ROUND_ROBIN"
    || (typeof config?.outboundWebhookUrl === "string" && !!config.outboundWebhookUrl.trim()));
}

export interface TransferField {
  key: string;
  label: string;
  title: string;
  fieldType: string;
  required: boolean;
  block: FormBlock;
  options?: { label: string; value: string }[];
  rows: string[];
}

export interface TransferEntry {
  /** 원본 answers 배열의 인덱스. 폼 간 varKey는 서로 무관하다. */
  source: number | "manual" | "skip";
  /** 직접 입력·단일 선택은 한 값, 복수 선택은 선택한 값들, 라디오 묶음은 행 순서별 값. */
  values: string[];
  mismatch?: boolean;
}

export type TransferEntries = Record<string, TransferEntry>;

function normalize(label: string) {
  return label.normalize("NFKC").replace(/[\s_*]/g, "").toLowerCase();
}

function synonym(label: string) {
  const text = normalize(label);
  if (/^(이름|성명|성함|고객명|신청자명|고객이름|name|fullname)$/.test(text)) return "name";
  if (/^(연락처|전화번호|전화|휴대폰(번호)?|휴대전화(번호)?|핸드폰(번호)?|phone(number)?|tel|mobile)$/.test(text)) return "phone";
  return null;
}

/** 한 블록씩 변환해 이름이 같은 질문도 합치지 않는다. 기존 수기 입력과 동일한 저장값을 사용한다. */
export function transferFields(blocks: FormBlock[]): TransferField[] {
  const fields: TransferField[] = [];
  const keys = new Set<string>();
  const counts = new Map<string, number>();
  for (const block of blocks) {
    const [column] = buildAnswerColumns([block]);
    if (!column?.label.trim()) continue;
    const key = String(block.id);
    if (!Number.isSafeInteger(block.id) || keys.has(key)) throw new Error("잘못된 입력 항목 ID");
    keys.add(key);
    const field = block.blockType === "CHOICE" ? choiceAsField(block) : block;
    const labels = (field.options?.choices as string[] | undefined) ?? [];
    const cards = block.content?.options as { blockMessage?: string }[] | undefined;
    const options = column.choices?.flatMap((value, i) => {
      if (field.fieldType === "single" && cards?.[i]?.blockMessage?.trim()) return [];
      return [{ label: labels[i]?.trim() || value, value }];
    });
    const label = column.label.trim();
    const name = normalize(label);
    counts.set(name, (counts.get(name) ?? 0) + 1);
    fields.push({
      key, label, title: label, fieldType: column.fieldType, required: column.required, block: field,
      options, rows: groupRows(field).map((row, i) => row || `질문 ${i + 1}`),
    });
  }
  const seen = new Map<string, number>();
  for (const field of fields) {
    const name = normalize(field.label);
    if (counts.get(name) === 1) continue;
    const index = (seen.get(name) ?? 0) + 1;
    seen.set(name, index);
    field.title = `${field.label} (${index})`;
  }
  return fields;
}

/** 저장값이 우선이다. 화면 라벨로 들어온 답변은 대상이 하나로 특정될 때만 저장값으로 바꾼다. */
function optionValue(field: TransferField, text: string): string | undefined {
  const options = field.options ?? [];
  if (options.some(o => o.value === text)) return text;
  const matches = options.filter(o => o.label === text);
  return matches.length === 1 ? matches[0].value : undefined;
}

function mapOptions(field: TransferField, text: string): string[] | null {
  if (!field.options) return [text];
  if (field.fieldType === "radio_group") {
    const values = field.rows.map(() => "");
    // 원본 groupAnswers의 순서는 대상 폼과 다를 수 있어 질문명으로 다시 맞춘다.
    for (const part of text.split(" / ")) {
      const row = field.rows.findIndex(name => part.startsWith(`${name}: `));
      if (row < 0 || values[row] || field.rows.lastIndexOf(field.rows[row]) !== row) return null;
      const answer = optionValue(field, part.slice(field.rows[row].length + 2));
      if (!answer) return null;
      values[row] = answer;
    }
    return values;
  }
  const single = optionValue(field, text);
  if (single) return [single];
  if (field.fieldType !== "checkbox") return null;
  const values = text.split(", ").map(part => optionValue(field, part));
  if (values.includes(undefined)) return null;
  return [...new Set(field.options.map(o => o.value).filter(v => values.includes(v)))];
}

export function transferEntry(field: TransferField, answers: LeadAnswer[], source: TransferEntry["source"]): TransferEntry {
  if (typeof source !== "number") return { source, values: [] };
  const text = answers[source]?.value?.trim();
  const values = text ? mapOptions(field, text) : null;
  return values ? { source, values } : { source, values: [], mismatch: true };
}

/** 양쪽에서 유일한 경우만 연결한다. 임의로 첫 번째 답변이나 첫 번째 동명 항목을 고르지 않는다. */
export function initialTransferEntries(fields: TransferField[], answers: LeadAnswer[]): TransferEntries {
  const entries: TransferEntries = {};
  for (const field of fields) {
    const name = normalize(field.label);
    const kind = synonym(field.label);
    let targets = fields.filter(f => normalize(f.label) === name);
    let sources = answers.filter(a => normalize(a.label) === name);
    if (!sources.length && kind) {
      targets = fields.filter(f => synonym(f.label) === kind);
      sources = answers.filter(a => synonym(a.label) === kind);
    }
    const match = name && targets.length === 1 && sources.length === 1 && sources[0].value?.trim();
    entries[field.key] = transferEntry(field, answers, match ? answers.indexOf(sources[0]) : "manual");
  }
  return entries;
}

export function transferValue(field: TransferField, entry: TransferEntry): string {
  if (entry.source === "skip" || entry.mismatch) return "";
  if (field.fieldType === "radio_group") {
    return field.rows.flatMap((row, i) => entry.values[i] ? [`${row}: ${entry.values[i]}`] : []).join(" / ");
  }
  return entry.values.join(", ").trim();
}

export function transferError(field: TransferField, entry: TransferEntry): string | null {
  if (entry.mismatch) return "원본 답변과 일치하는 선택지가 없습니다. 접수할 값을 다시 선택해주세요.";
  const value = transferValue(field, entry);
  if (!value) return field.required ? "필수 항목입니다. 접수할 값을 입력해주세요." : null;
  if (field.options) {
    if (field.required && field.rows.some((_, i) => !entry.values[i])) return "모든 질문에 답변해주세요.";
    return entry.values.some(v => v && !field.options!.some(o => o.value === v)) ? "접수할 값을 다시 선택해주세요." : null;
  }
  if (field.fieldType === "date" && (!/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString().slice(0, 10) !== value)) return "날짜를 연-월-일 형식으로 입력해주세요.";
  // 주소와 상세주소는 원본 리드에 이미 한 문자열로 합쳐져 있다.
  return field.fieldType === "address_detail" ? null : fieldBlockError(field.block, value);
}

/** 최종 확인 화면과 요청 본문이 같은 값을 쓰도록 한 번만 직렬화한다. */
export function transferPayload(fields: TransferField[], entries: TransferEntries) {
  const answers: Record<string, string> = {};
  const sourceIndices: Record<string, number> = {};
  for (const field of fields) {
    const entry = entries[field.key];
    answers[field.key] = transferValue(field, entry);
    if (typeof entry.source === "number" && answers[field.key]) sourceIndices[field.key] = entry.source;
  }
  return { answers, sourceIndices };
}
