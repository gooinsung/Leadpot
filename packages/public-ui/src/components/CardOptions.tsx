"use client";

interface CardOptionsProps {
  options: { label?: string; desc?: string }[];
  selected: number[];
  multi: boolean;
  accent: string;
  onPick: (index: number) => void;
  preview?: boolean;
}

// 질문마다 새로 마운트한다. 이전 단계로 돌아올 때 페이지는 움직이지 않고 선택한 카드만 보이게 한다.
function revealSelection(list: HTMLDivElement | null) {
  if (!list || list.scrollHeight <= list.clientHeight) return;
  const card = list.querySelector<HTMLElement>(".sel");
  if (!card) return;
  const top = card.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (top + card.offsetHeight > list.clientHeight) {
    list.scrollTop = top - Math.max(0, (list.clientHeight - card.offsetHeight) / 2);
  }
}

export function CardOptions({ options, selected, multi, accent, onPick, preview }: CardOptionsProps) {
  return (
    <div className={multi ? "sfr-options" : "sfr-options sfr-options-single"} ref={multi ? undefined : revealSelection}>
      {options.map((o, i) => {
        const active = selected.includes(i);
        return (
          <button
            key={i}
            type="button"
            className={active ? "sfr-opt sel" : "sfr-opt"}
            aria-pressed={active}
            style={active ? { borderColor: accent, background: `${accent}1f` } : undefined}
            onClick={() => onPick(i)}
          >
            <span className="sfr-opt-t">{o.label || `선택지 ${i + 1}`}</span>
            {o.desc && <span className="sfr-opt-d">{o.desc}</span>}
          </button>
        );
      })}
      {preview && options.length === 0 && <p className="dash-sub">선택지를 추가하세요.</p>}
    </div>
  );
}
