import { describe, expect, it } from "vitest";
import { landingFormProps } from "./formStyle";

describe("랜딩 리드폼 배경색", () => {
  it("미지정, 잘못된 색상, 다른 블록은 기존 스타일을 유지한다", () => {
    const style = { marginTop: "12px" };
    expect(landingFormProps({ type: "FORM" }, style)).toEqual({ style });
    expect(landingFormProps({ type: "FORM", formBgColor: "url(test)" }, style)).toEqual({ style });
    expect(landingFormProps({ type: "TEXT", formBgColor: "#112233" }, style)).toEqual({ style });
  });
  it("같은 폼도 블록별로 다른 색을 적용하며 여백을 보존한다", () => {
    const block = { type: "FORM", formId: 10 } as const;
    const dark = landingFormProps({ ...block, formBgColor: "#14172a" }, { marginTop: "2px" });
    expect(dark.style).toMatchObject({ backgroundColor: "#14172a", marginTop: "2px", color: "#ffffff" });
    expect(dark["data-form-dark"]).toBe("true");
    const light = landingFormProps({ ...block, formBgColor: "#ffedcc" });
    expect(light.style).toMatchObject({ backgroundColor: "#ffedcc", color: "#14172a" });
    expect(light["data-form-dark"]).toBeUndefined();
    expect(landingFormProps(block).style).toBeUndefined();
  });
});
