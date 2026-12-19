// @leadpot/public-ui — 공개 랜딩·리드폼 렌더링 공용 패키지.
// frontend(관리앱·/f/{id}·서브도메인 미리보기·임베드)와 renderer(SSR 공개 랜딩)가 함께 쓴다.
// 두 앱이 같은 컴포넌트를 쓰게 해 "크롤러가 보는 화면 ≠ 실사용자가 보는 화면" 드리프트를 막는다.
// (docs/SSR-LANDING-PLAN.md §5-2)

export * from "./api/client";
export { ADDRESS_TOKENS, type AddressParts } from "./lib/addressParts";

export { LandingView, LandingFormCard, floatingWrap } from "./components/LandingView";
export { CardOptions } from "./components/CardOptions";
export { PublicFormView } from "./components/PublicFormView";
export { PublicFormPageView } from "./components/PublicFormPageView";
export { HtmlBlock } from "./components/HtmlBlock";
export { withAnim, useRevealAnimations } from "./components/AnimWrap";
export { BLOCK_ANIMS, BLOCK_ANIM_DELAYS, usesAnimations, type BlockAnim } from "./lib/blockAnim";
export {
  LandingCtaButton,
  SubmitCtaButton,
  CTA_BUTTON_EFFECTS,
  CTA_FONT_SIZES,
  CTA_RADII,
  CTA_SIZES,
  CTA_TEXT_EFFECTS,
  resolveCtaStyle,
  type CtaStyle,
} from "./components/LandingCtaButton";
export { PhoneInput3 } from "./components/PhoneInput3";
export { RadioGroupInput } from "./components/RadioGroupInput";
export { ButtonChoiceInput } from "./components/ButtonChoiceInput";
export { AddressInput } from "./components/AddressInput";

export { ConsentItemRow } from "./components/formRenderers/ConsentItemRow";
export {
  FormTextBlock,
  TEXT_EFFECTS,
  TEXT_SIZES,
  resolveTextBlockStyle,
  type TextBlockStyle,
} from "./components/formRenderers/FormTextBlock";
export { CompletionView } from "./components/formRenderers/CompletionView";
export { CalcFollowUp, CalcGateView, CalcLoadingView, CalcResultView } from "./components/formRenderers/CalcResultView";
export {
  DEFAULT_SUBMIT_LABEL,
  descEmphasisClass,
  descEmphasisLevel,
  landingFormProps,
  resolveConceptBg,
  resolveStyle,
  resolveSubmitLabel,
  textOn,
  type DescEmphasis,
  type ResolvedStyle,
} from "./components/formRenderers/formStyle";

export {
  GROUP_DEFAULT_CHOICES,
  INPUT_FIELD_TYPES,
  OPTION_FIELD_TYPES,
  STEP_ANSWER_TYPES,
  STEP_CARD_TYPES,
  choiceAsField,
  choiceSaveValue,
  dateRange,
  blockedDays,
  minDateAfterToggle,
  type BlockedDay,
  numberRange,
  isRelativeDateBound,
  resolveDateBound,
  fieldAnswer,
  fieldSaveValues,
  groupRows,
  joinGroupPicks,
  parseGroupPicks,
  fieldDefaultValue,
  isCardAnswerType,
  isListField,
  isMultiPick,
  buttonChoiceLayout,
  buttonChoiceRows,
  type ButtonChoiceLayout,
  normalizeAnswerType,
  parsePicked,
  stepAnswerType,
} from "./lib/fieldTypes";
export { parseUtm } from "./lib/utm";
export { sanitizeHtml } from "./lib/sanitizeHtml";
export { hydrateLiveMarkers } from "./lib/liveMarkers";
export { initPixels, firePixelLead, type PixelConfig } from "./lib/pixels";
export { currentSubdomain, appBaseUrl, setAppBaseUrl, consentDocUrl, publicSiteUrl } from "./lib/site";
export { findCalculator, CALCULATORS } from "./lib/calculators/registry";
export type { CalcView, CalculatorDef } from "./lib/calculators/types";

export { useChoiceNotice } from "./components/ChoiceNotice";
export { landingBlockStyle } from "./lib/landingBlockStyle";
