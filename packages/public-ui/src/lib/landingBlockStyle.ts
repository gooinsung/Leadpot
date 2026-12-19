import type { CSSProperties } from "react";
import type { LandingBlock } from "../api/client";

/** 편집 미리보기와 공개 랜딩에서 기본 패딩과 직접 입력한 바깥 여백을 구분한다. */
export function landingBlockStyle(b: LandingBlock): CSSProperties {
  const px = (v: unknown) => (v == null || v === "" ? undefined : `${Number(v)}px`);
  const base: CSSProperties = { marginTop: px(b.mt), marginBottom: px(b.mb) };
  if (b.type === "HTML" && b.removeVerticalPadding === true) {
    base.paddingTop = 0;
    base.paddingBottom = 0;
  }
  if (b.full) return { ...base, marginLeft: 0, marginRight: 0, paddingLeft: 0, paddingRight: 0, width: "100%" };
  return { ...base, marginLeft: px(b.mx), marginRight: px(b.mx) };
}
