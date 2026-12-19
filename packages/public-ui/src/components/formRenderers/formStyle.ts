import type { CSSProperties } from "react";
import type { FormInput, LandingBlock } from "../../api/client";

/**
 * '제출 버튼 문구'의 손대지 않은 씨앗값(FormEditPage 의 useState 기본값과 동일해야 한다).
 * 계산기가 붙은 폼에서 마케터가 아직 이 값을 안 건드렸으면 계산기의 CTA 문구를 대신 쓴다 —
 * 반대로 이 값과 다르면 마케터가 직접 입력한 것이므로 그 값이 항상 이긴다.
 */
export const DEFAULT_SUBMIT_LABEL = "무료 상담 신청";

/** 마지막 제출 버튼에 실제로 쓸 문구. 마케터 설정 > 계산기 기본 CTA > 범용 기본값 순. */
export function resolveSubmitLabel(form: FormInput, calcSubmitLabel: string | undefined): string {
  const configured = form.submitButtonConfig?.label as string | undefined;
  if (configured && configured !== DEFAULT_SUBMIT_LABEL) return configured;
  return calcSubmitLabel || configured || "제출하기";
}

export interface ResolvedStyle {
  buttonColor: string;
  accentColor: string;
  buttonText: string; // 버튼 배경 대비 텍스트 색
  accentText: string;
}

/** 리드폼 styleConfig 에서 색상을 해석(기본값 포함)하고 대비 텍스트 색을 계산. */
export function resolveStyle(form: FormInput): ResolvedStyle {
  const buttonColor = (form.styleConfig?.buttonColor as string) || "#12b886";
  const accentColor = (form.styleConfig?.accentColor as string) || "#3a43c0";
  return {
    buttonColor,
    accentColor,
    buttonText: textOn(buttonColor),
    accentText: textOn(accentColor),
  };
}

/** 배경색 위에서 읽기 쉬운 텍스트 색(흰/잉크)을 luminance 로 결정. */
export function textOn(hex: string): string {
  const c = (hex || "").replace("#", "");
  if (c.length < 6) return "#ffffff";
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  return lum > 150 ? "#14172a" : "#ffffff";
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * 랜딩페이지 전체 배경 컬러(V43, `landing_pages.bg_color`) — 화이트(기본)·블랙·블루 프리셋 +
 * 커스텀. 입력폼(카드)이 아니라 랜딩페이지 자체의 설정이라 `bgColor` 를 직접 속성으로 갖는
 * 대상(`PublicLanding`)이면 무엇이든 받는다.
 *
 * ⚠️ 원래는 리드폼 `styleConfig.bgColor`(카드 배경 컨셉)였다가, 실제로 켜본 사용자 피드백으로
 * 여러 번 뒤집힌 끝에(2026-09-08) "입력폼이 아니라 랜딩페이지 자체에 배경 컬러"로 최종 결정됐다
 * — 그래서 랜딩의 `bgColor` 를 직접 읽는다(중첩된 styleConfig 가 아니다).
 */
export function resolveConceptBg(target: { bgColor?: string | null }): string | undefined {
  const bg = (target.bgColor || "").trim();
  return HEX_RE.test(bg) ? bg : undefined;
}

/** 항목 설명 강조 단계. 레거시 데이터는 boolean(true=강조)이었다 — true 는 "redbold"로 취급. */
export type DescEmphasis = "none" | "bold" | "red" | "redbold";
export function descEmphasisLevel(v: unknown): DescEmphasis {
  if (v === true) return "redbold";
  if (v === "bold" || v === "red" || v === "redbold") return v;
  return "none";
}
/** `field-desc` 뒤에 붙일 클래스 접미사("" 또는 " emphasis-*"). */
export function descEmphasisClass(v: unknown): string {
  const level = descEmphasisLevel(v);
  return level === "none" ? "" : ` emphasis-${level}`;
}

/** 폼 자체의 설정과 분리한 랜딩 블록별 배경. 편집기 미리보기와 공개 화면이 공유한다. */
export function landingFormProps(block: LandingBlock, style?: CSSProperties) {
  const color = typeof block.formBgColor === "string" && block.type === "FORM"
    ? resolveConceptBg({ bgColor: block.formBgColor }) : undefined;
  if (!color) return { style };
  const ink = textOn(color);
  return {
    "data-form-dark": ink === "#ffffff" ? "true" : undefined,
    style: { ...style, backgroundColor: color, "--lp-form-bg": color, color: ink } as CSSProperties,
  };
}
