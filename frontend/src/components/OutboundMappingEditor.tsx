import { ADDRESS_TOKENS, choiceAsField, groupRows, stepAnswerType } from "@leadpot/public-ui";
import type { FormBlock, OutboundWebhookParam } from "../api/client";
import type { OutboundEndpoint } from "../lib/outboundSettings";

/** 단일 업체와 교대 전송의 모든 업체가 같은 매핑 편집기를 사용한다. */
export function OutboundMappingEditor({ endpoint, onChange, answerBlocks, blockLabel }: {
  endpoint: OutboundEndpoint;
  onChange: (patch: Partial<OutboundEndpoint>) => void;
  answerBlocks: FormBlock[];
  blockLabel: (block: FormBlock) => string;
}) {
  const { url, method, params } = endpoint;
  function addOutboundParam() {
    onChange({ params: [...params, { name: "", source: "fixed", value: "" }] });
  }
  function patchOutboundParam(i: number, patch: Partial<OutboundWebhookParam>) {
    onChange({ params: params.map((p, idx) => (idx === i ? { ...p, ...patch } : p)) });
  }
  function removeOutboundParam(i: number) {
    onChange({ params: params.filter((_, idx) => idx !== i) });
  }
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

  return (
    <>
      <label className="field">
        <span className="field-label">전달 URL</span>
        <input
          className="input"
          value={url}
          onChange={(e) => onChange({ url: e.target.value })}
          placeholder="https://example.com/receive.php"
        />
      </label>
      <label className="field">
        <span className="field-label">전송 방식</span>
        <select
          className="input"
          style={{ maxWidth: 160 }}
          value={method}
          onChange={(e) => onChange({ method: e.target.value as "GET" | "POST" })}
        >
          <option value="GET">GET</option>
          <option value="POST">POST</option>
        </select>
      </label>
      <div>
        <span className="field-label">전달 파라미터</span>
        {params.map((p, i) => (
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
      {url && params.some((p) => p.name.trim()) && (
        <span className="dash-sub" style={{ fontSize: 12, wordBreak: "break-all" }}>
          예시({method}): {url}
          {method === "GET"
            ? `?${params.filter((p) => p.name.trim()).map((p) => `${p.name}=...`).join("&")}`
            : " (파라미터는 POST 본문으로 전송)"}
        </span>
      )}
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
