import { describe, expect, it } from "vitest";
import type { FormBlock, LeadAnswer } from "../api/client";
import { initialTransferEntries, transferEntry, transferError, transferFields, transferOutboundAvailable, transferPayload, transferValue } from "./leadTransfer";

function input(id: number, label: string, fieldType = "text", options?: FormBlock["options"]): FormBlock {
  return { id, sortOrder: id, blockType: "FIELD", fieldType, label, options, varKey: "f" + id };
}

function step(id: number, question: string, answerType: string, options: unknown[]): FormBlock {
  return { id, sortOrder: id, blockType: "CHOICE", content: { question, answerType, options } };
}

describe("리드폼 간 접수", () => {
  it("단일 URL이 비었거나 해당 모드의 연동이 꺼진 경우 전송할 수 없다", () => {
    const single = { outboundWebhookEnabled: true, outboundWebhookUrl: "https://example.org" };
    expect(transferOutboundAvailable()).toBe(false);
    expect(transferOutboundAvailable(single)).toBe(true);
    expect(transferOutboundAvailable({ ...single, outboundWebhookUrl: "  " })).toBe(false);
    expect(transferOutboundAvailable({ ...single, outboundWebhookEnabled: false })).toBe(false);
    expect(transferOutboundAvailable({ ...single, outboundMode: "ROUND_ROBIN" })).toBe(false);
    expect(transferOutboundAvailable({ outboundMode: "ROUND_ROBIN", outboundRoutingEnabled: true })).toBe(true);
  });

  it("변수키·항목 순서를 무시하고 유일한 이름·연락처와 동일 항목을 자동 연결한다", () => {
    const fields = transferFields([
      input(3, "성함"), input(4, "연락처", "tel"), input(5, "상담 희망일"),
      input(6, "가족 이름"), input(7, "  "), { id: 8, sortOrder: 8, blockType: "CALC" },
    ]);
    const original = [
      { label: "전화번호", value: "010-1234-5678", varKey: "f3" },
      { label: "이름", value: "홍길동", varKey: "f4" },
      { label: "상담희망일", value: "  내일 " },
    ];
    const entries = initialTransferEntries(fields, original);
    expect(transferPayload(fields, entries)).toEqual({
      answers: { "3": "홍길동", "4": "010-1234-5678", "5": "내일", "6": "" },
      sourceIndices: { "3": 1, "4": 0, "5": 2 },
    });
    expect(original[2].value).toBe("  내일 ");
  });

  it("동명 항목과 모호한 유사 항목은 직접 연결할 수 있고 블록 ID로 분리한다", () => {
    const fields = transferFields([input(11, "지역"), step(12, "지역", "text", []), input(13, "성명"), input(14, "나이")]);
    const original = [
      { label: "지역", value: "서울" }, { label: "성함", value: "홍길동" }, { label: "이름", value: "김리드" },
      { label: "나이", value: "31" }, { label: "나이", value: "32" },
    ];
    const entries = initialTransferEntries(fields, original);
    expect(fields.map(f => f.title)).toEqual(["지역 (1)", "지역 (2)", "성명", "나이"]);
    expect(Object.values(entries).every(e => e.source === "manual")).toBe(true);
    entries["11"] = transferEntry(fields[0], original, 0);
    entries["12"] = { source: "manual", values: ["인천"] };
    entries["14"] = transferEntry(fields[3], original, 4);
    expect(transferPayload(fields, entries)).toEqual({
      answers: { "11": "서울", "12": "인천", "13": "", "14": "32" },
      sourceIndices: { "11": 0, "14": 4 },
    });
    expect(() => transferFields([input(1, "이름"), input(1, "직업")])).toThrow();
    expect(() => transferFields([{ ...input(1, "이름"), id: undefined }])).toThrow();
  });

  it("카드 선택은 허용된 DB 값으로만 변환하고 진행 차단 선택지를 제외한다", () => {
    const [field] = transferFields([step(21, "지역", "single", [
      { label: "부산", saveAs: "BUS" }, { label: "그 외", saveAs: "ETC", blockMessage: "접수 불가" },
    ])]);
    expect(field.options).toEqual([{ label: "부산", value: "BUS" }]);
    for (const value of ["부산", "BUS", "그 외", "ETC", "서울"]) {
      const entry = transferEntry(field, [{ label: "지역", value }], 0);
      if (["부산", "BUS"].includes(value)) {
        expect(transferError(field, entry)).toBeNull();
        expect(transferValue(field, entry)).toBe("BUS");
      } else {
        expect(transferError(field, entry)).toContain("선택지");
        expect(transferValue(field, entry)).toBe("");
      }
    }
  });

  it("복수 선택은 대상 순서대로 저장하며 맞지 않는 값이 섞이면 누락 없이 확인을 요청한다", () => {
    const [field, card] = transferFields([
      input(31, "지역", "button_choice", { choices: ["서울", "경기"], saveValues: ["S", "G"], multiple: true }),
      step(32, "지역", "multi", [{ label: "서울", saveAs: "S" }, { label: "경기", saveAs: "G" }]),
    ]);
    for (const f of [field, card]) {
      const values: LeadAnswer[] = [{ label: "지역", value: "G, 서울" }, { label: "지역", value: "서울, 부산" }];
      expect(transferValue(f, transferEntry(f, values, 0))).toBe("S, G");
      expect(transferError(f, transferEntry(f, values, 1))).toContain("선택지");
      expect(transferError(f, transferEntry(f, values, "skip"))).toBeNull();
    }
  });

  it("라디오 묶음의 질문과 저장값을 대상 순서로 맞추고 선택 항목에서만 일부 행을 생략한다", () => {
    const [field] = transferFields([
      input(41, "혜택", "radio_group", { rows: ["청소", "이사"], choices: ["필요", "불필요"], saveValues: ["Y", "N"] }),
    ]);
    const answers = [{ label: "혜택", value: "이사: 필요 / 청소: N" }, { label: "혜택", value: "이사: Y" }];
    expect(transferValue(field, transferEntry(field, answers, 0))).toBe("청소: N / 이사: Y");
    const partial = transferEntry(field, answers, 1);
    expect(transferValue(field, partial)).toBe("이사: Y");
    expect(transferError(field, partial)).toBeNull();
    expect(transferError({ ...field, required: true }, partial)).toContain("모든 질문");
  });

  it("주소를 수정하면 기존 주소 조각을 전달하지 않고 선택 항목을 건너뛸 수 있다", () => {
    const fields = transferFields([input(101, "주소", "address_detail"), input(102, "상담 메모")]);
    const original = [{ label: "주소", value: "서울 101호", addressDetail: "101호" }, { label: "상담 메모", value: "메모" }];
    const entries = initialTransferEntries(fields, original);
    expect(transferPayload(fields, entries).sourceIndices).toEqual({ "101": 0, "102": 1 });
    entries["101"] = { source: "manual", values: ["경기 102호"] };
    entries["102"] = transferEntry(fields[1], original, "skip");
    expect(transferPayload(fields, entries)).toEqual({ answers: { "101": "경기 102호", "102": "" }, sourceIndices: {} });
  });

  it("필수와 형식·범위를 확인한다", () => {
    const fields = transferFields([
      { ...input(1, "이름"), required: true }, input(2, "연락처", "tel"), input(3, "나이", "number", { minNumber: 19 }),
      input(4, "상담일", "date"), input(5, "이메일", "email"),
    ]);
    const invalid = [" ", "123", "18", "2026-02-29", "noemail"];
    const valid = ["홍길동", "010-1234-5678", "19", "2026-02-28", "test@example.org"];
    fields.forEach((field, i) => {
      expect(transferError(field, { source: "manual", values: [invalid[i]] })).toBeTruthy();
      expect(transferError(field, { source: "manual", values: [valid[i]] })).toBeNull();
    });
  });
});
