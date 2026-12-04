import { formatMoneyDigits, moneyPreview, parseMoneyDigits } from "../../lib/calculators/stepInputs";

/**
 * 금액 입력칸 — 오른쪽 안쪽에 단위("만원")를 크게 붙이고, 아래에 한글 금액을 실시간으로 보여준다.
 *
 * 단위가 안 보이면 "5천만원"을 `50000000` 으로 넣는 실수가 난다(사용자 지적 2026-12-04).
 * `value`·`onChange` 는 **숫자만**(콤마 없음) 주고받는다 — 콤마는 표시에만 쓴다.
 * `type="number"` 를 쓰지 않는 이유: 콤마를 넣을 수 없고, 모바일에서 스크롤로 값이 바뀌는 사고가 난다.
 */
export function MoneyInput({
  value,
  onChange,
  unit,
  placeholder,
  accent,
  id,
}: {
  value: string;
  onChange: (digits: string) => void;
  unit?: string;
  placeholder?: string;
  accent: string;
  id: string;
}) {
  const preview = moneyPreview(value, unit);
  return (
    <div className="money-input">
      <div className="money-input-box" style={{ ["--money-accent" as string]: accent }}>
        <input
          id={id}
          className="input money-input-field"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={placeholder ?? ""}
          value={formatMoneyDigits(value)}
          onChange={(e) => onChange(parseMoneyDigits(e.target.value))}
        />
        {unit && <span className="money-input-unit" aria-hidden="true">{unit}</span>}
      </div>
      <p className="money-input-preview" aria-live="polite">
        {preview || " "}
      </p>
    </div>
  );
}
