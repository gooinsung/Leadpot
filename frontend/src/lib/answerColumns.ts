import { OPTION_FIELD_TYPES, choiceAsField, fieldSaveValues, isMultiPick, type FormBlock } from "@leadpot/public-ui";

/** 리드 답변 입력칸 하나 — 수기 등록·리드 수정이 함께 쓴다. */
export interface LeadAnswerColumn {
  label: string;
  /** text·tel·email·number·date·textarea·select·radio·checkbox */
  fieldType: string;
  required: boolean;
  placeholder?: string;
  /** 선택형이면 고를 수 있는 값(DB 저장값). */
  choices?: string[];
}

/** 수기 등록 입력 모양 — '버튼 선택'은 단일이면 라디오(선택박스), 다중이면 체크박스와 같은 값을 만든다. */
function manualFieldType(b: FormBlock): string {
  if (b.fieldType === "button_choice") return isMultiPick(b) ? "checkbox" : "radio";
  return b.fieldType || "text";
}

/**
 * 리드폼의 FIELD·CHOICE 항목(라벨/질문)을 순서대로, 중복 제거해 입력칸 목록으로 만든다.
 * 백엔드 가져오기·수기 등록·리드 수정(answerColumnLabels)과 같은 규칙이다.
 */
export function buildAnswerColumns(blocks: FormBlock[]): LeadAnswerColumn[] {
  const seen = new Set<string>();
  const out: LeadAnswerColumn[] = [];
  for (const b of blocks) {
    if (b.blockType === "FIELD" && b.label && !seen.has(b.label)) {
      seen.add(b.label);
      out.push({
        label: b.label,
        fieldType: manualFieldType(b),
        required: Boolean(b.required),
        placeholder: b.placeholder || undefined,
        // 공개 폼 접수와 같은 값이 들어가게 선택지의 DB 저장값으로 고른다.
        choices: OPTION_FIELD_TYPES.includes(b.fieldType ?? "") ? fieldSaveValues(b) : undefined,
      });
    } else if (b.blockType === "CHOICE") {
      const q = (b.content?.question as string) || "";
      if (q && !seen.has(q)) {
        seen.add(q);
        // 스텝형 질문도 기본형 항목과 같은 입력으로 — 카드형은 단일=라디오, 다중=체크박스와 같은 값을 만든다.
        const f = choiceAsField(b);
        const at = f.fieldType === "single" ? "radio" : f.fieldType === "multi" ? "checkbox" : manualFieldType(f);
        out.push({
          label: q,
          fieldType: at,
          required: Boolean(f.required),
          placeholder: f.placeholder || undefined,
          choices: OPTION_FIELD_TYPES.includes(at) ? fieldSaveValues(f) : undefined,
        });
      }
    }
  }
  return out;
}
