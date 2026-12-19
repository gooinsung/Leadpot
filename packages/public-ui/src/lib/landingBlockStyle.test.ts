import { expect, it } from "vitest";
import { landingBlockStyle } from "./landingBlockStyle";

it("기존 HTML과 다른 종류의 블록은 기본 패딩을 유지한다", () => {
  expect(landingBlockStyle({ type: "HTML", full: true })).not.toHaveProperty("paddingTop");
  expect(landingBlockStyle({ type: "FORM", removeVerticalPadding: true })).not.toHaveProperty("paddingBottom");
});

it("HTML 상하 기본 패딩만 제거하고 직접 지정한 여백은 보존한다", () => {
  const style = landingBlockStyle({ type: "HTML", removeVerticalPadding: true, mt: 6, mb: 7, mx: 2 });
  expect(style).toMatchObject({ paddingTop: 0, paddingBottom: 0, marginTop: "6px", marginBottom: "7px", marginLeft: "2px" });
  expect(style).not.toHaveProperty("paddingLeft");
});

it("전체 폭과 상하 기본 여백 제거를 함께 쓸 수 있다", () => {
  expect(landingBlockStyle({ type: "HTML", full: true, removeVerticalPadding: true }))
    .toMatchObject({ paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0, width: "100%" });
});
