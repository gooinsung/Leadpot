import { expect, it } from "vitest";
import type { FormBlock } from "../api/client";
import { blockedMessage } from "./ChoiceNotice";

function question(answerType?: string): FormBlock {
  return {
    sortOrder: 0, blockType: "CHOICE",
    content: { answerType, options: [
      { label: "서울" },
      { label: "기타", saveAs: "other", blockMessage: " 서울만 가능 " },
    ] },
  };
}

it("선택한 카드에만 안내를 적용하고 DB 저장값과 구분한다", () => {
  expect(blockedMessage(question("single"), 1)).toBe("서울만 가능");
  expect(blockedMessage(question("single"), 0)).toBe("");
  expect(blockedMessage(question("single"), undefined)).toBe("");
});

it("기존 기본 카드 형식은 지원하고 다중 선택이나 다른 입력 유형은 차단하지 않는다", () => {
  expect(blockedMessage(question(), 1)).toBe("서울만 가능");
  expect(blockedMessage(question("multi"), 1)).toBe("");
  expect(blockedMessage(question("radio"), 1)).toBe("");
  expect(blockedMessage(undefined, 1)).toBe("");
});
