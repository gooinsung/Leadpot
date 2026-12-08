import type { LeadAnswerColumn } from "../lib/answerColumns";

interface Props {
  columns: LeadAnswerColumn[];
  values: Record<string, string>;
  onChange: (label: string, value: string) => void;
  disabled?: boolean;
}

/** 라벨→값 입력 목록. 선택형은 선택박스/체크박스로, 나머지는 입력형에 맞는 입력칸으로 보여준다. */
export function LeadAnswerFields({ columns, values, onChange, disabled }: Props) {
  return (
    <>
      {columns.map((c) => {
        const value = values[c.label] ?? "";
        // 선택형은 지금 선택지에 없는 값(접수 뒤 선택지가 바뀐 경우)도 사라지지 않게 목록 끝에 남긴다.
        const choices = c.choices && c.choices.length > 0 ? c.choices : null;
        return (
          <div key={c.label} className="field">
            <label>
              {c.label}
              {c.required && <span style={{ color: "var(--danger, #e53e3e)" }}> *</span>}
            </label>
            {c.fieldType === "checkbox" && choices ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {(() => {
                  // 공개 폼과 같은 형식 — 고른 값을 선택지 순서대로 ", " 로 잇는다.
                  const picked = value.split(", ").filter(Boolean);
                  const extra = picked.filter((p) => !choices.includes(p));
                  const all = [...choices, ...extra];
                  return all.map((choice) => (
                    <label key={choice} className="fr-check">
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={picked.includes(choice)}
                        onChange={(e) => {
                          const next = all.filter((x) => (x === choice ? e.target.checked : picked.includes(x)));
                          onChange(c.label, next.join(", "));
                        }}
                      />{" "}
                      {choice}
                    </label>
                  ));
                })()}
              </div>
            ) : (c.fieldType === "select" || c.fieldType === "radio") && choices ? (
              <select className="input" disabled={disabled} value={value} onChange={(e) => onChange(c.label, e.target.value)}>
                <option value="">선택 안 함</option>
                {choices.map((choice) => (
                  <option key={choice} value={choice}>{choice}</option>
                ))}
                {value && !choices.includes(value) && <option value={value}>{value}</option>}
              </select>
            ) : c.fieldType === "textarea" ? (
              <textarea
                className="input"
                rows={2}
                disabled={disabled}
                value={value}
                placeholder={c.placeholder}
                onChange={(e) => onChange(c.label, e.target.value)}
              />
            ) : (
              <input
                className="input"
                disabled={disabled}
                type={c.fieldType === "email" ? "email" : c.fieldType === "date" ? "date" : c.fieldType === "number" ? "number" : c.fieldType === "tel" ? "tel" : "text"}
                value={value}
                placeholder={c.placeholder}
                onChange={(e) => onChange(c.label, e.target.value)}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
