"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { getLandingLive, recordEvent, recordEventBeacon, recordVisit, type FormDetail, type LandingBlock, type LandingLive, type PublicLanding } from "../api/client";
import { HtmlBlock } from "./HtmlBlock";
import { useRevealAnimations, withAnim } from "./AnimWrap";
import { ANIM_BOOT_SCRIPT, usesAnimations } from "../lib/blockAnim";
import { LandingCtaButton } from "./LandingCtaButton";
import { PublicFormView } from "./PublicFormView";
import { landingFormProps, resolveConceptBg, resolveStyle } from "./formRenderers/formStyle";
import { hydrateLiveMarkers } from "../lib/liveMarkers";
import { sanitizeHtml } from "../lib/sanitizeHtml";
import { allowIframeScroll } from "../lib/embed";
import { initPixels, mergeFormPixels, googleOnlyPixels } from "../lib/pixels";
import { parseUtm } from "../lib/utm";

/**
 * 블록 여백(위/아래/좌우, px) → 인라인 스타일.
 *
 * <p>`full`(전체 폭)이 켜진 블록은 좌우 여백을 0으로 눌러 화면 끝까지 채운다.
 * HTML·텍스트 블록은 CSS 에서 좌우 20px 패딩을 갖는데(가독성 기본값), 직접 만든
 * 풀폭 디자인에는 그게 흰 띠로 보인다. **인라인으로만 덮으므로 이 값을 안 켠 블록은
 * 지금과 완전히 동일하다**(기존 랜딩 영향 없음).
 */
function blockStyle(b: LandingBlock): CSSProperties {
  const px = (v: unknown) => (v == null || v === "" ? undefined : `${Number(v)}px`);
  const base: CSSProperties = { marginTop: px(b.mt), marginBottom: px(b.mb) };
  if (b.full) return { ...base, marginLeft: 0, marginRight: 0, paddingLeft: 0, paddingRight: 0, width: "100%" };
  return { ...base, marginLeft: px(b.mx), marginRight: px(b.mx) };
}

/**
 * '화면 아래에 고정'(block.floating)을 켠 CTA 버튼은 스크롤해도 화면 하단에 붙어 있는 플로팅 버튼으로 감싼다
 * (사용자 요청 2026-11-23). 블록 여백(mt/mb/mx)은 플로팅에선 쓰지 않는다. 편집기 미리보기도 같은 함수를 쓴다.
 */
export function floatingWrap(b: LandingBlock, key: number, cta: ReactNode): ReactNode {
  if (!b.floating) return cta;
  return (
    <div key={key} className="landing-floating-cta">
      {cta}
    </div>
  );
}

/**
 * 공개 랜딩 렌더(모바일 최적화). 블록 렌더 + 인라인 리드폼 / CTA 오버레이. 데이터 로딩은 상위 페이지가 담당.
 *
 * `initialLive` — SSR 렌더러가 서버에서 이미 가져온 실시간 집계를 넘길 때 쓴다(docs/SSR-LANDING-PLAN.md §6-2).
 * 주면 마운트 시 다시 API 를 부르지 않는다(불필요한 재요청·깜빡임 방지). 생략하면(기존 CSR 경로) 지금처럼
 * 마운트 후 `getLandingLive` 를 호출해 채운다.
 */
export function LandingView({ landing, initialLive = null }: { landing: PublicLanding; initialLive?: LandingLive | null }) {
  const [openForm, setOpenForm] = useState<{ form: FormDetail; block: LandingBlock } | null>(null);
  // 외부 폼(EMBED 블록) 임베드 코드 — 리드폼과 같은 오버레이/풀스크린 틀에 띄운다(사용자 지시 2026-10-20).
  const [overlayEmbed, setOverlayEmbed] = useState<string | null>(null);
  const [fullscreenEmbed, setFullscreenEmbed] = useState<string | null>(null);
  // 오버레이·풀스크린이 열려 있으면 뒤 페이지 스크롤을 잠근다 — 안 잠그면 창 안이 아니라 메인 페이지가 스크롤된다.
  const modalOpen = openForm != null || fullscreenEmbed != null || overlayEmbed != null;
  const [live, setLive] = useState<LandingLive | null>(initialLive);

  /**
   * 방문 기록 + 광고 픽셀 초기화(페이지 로드 1회).
   *
   * ⚠️ SSR 전환(2026-09) 때 옛 CSR 래퍼(`PublicSitePage.tsx`)에만 있던 이 로직이 새 SSR 진입점
   * (`renderer/.../site/[subdomain]/[identifier]/page.tsx`)으로 옮겨지지 않아, 실서비스 랜딩에서
   * 방문 기록·광고 픽셀(메타·당근 등)이 전혀 발사되지 않는 회귀가 있었다(2026-09-08 발견).
   * 페이지별 래퍼가 각자 기억해서 불러야 하는 구조가 원인이었으므로, 공유 컴포넌트인 여기에
   * 내장해 재발을 막는다 — `LandingView`를 쓰는 곳(SSR 렌더러·CSR 래퍼)은 아무것도 더 안 해도 된다.
   *
   * `googleAdsSafe` 랜딩은 구글(GA4/Google Ads) 픽셀만 로드한다 — 메타·틱톡·카카오·당근·토스
   * 스크립트가 구글 심사용 페이지에 함께 실려 나가지 않도록(사용자 결정, 2026-09-08).
   */
  const visited = useRef(false);
  useEffect(() => {
    if (visited.current) return;
    visited.current = true;
    recordVisit({ landingPageId: landing.id, utm: parseUtm() });
    const pixelCfg = mergeFormPixels(landing.forms);
    initPixels(landing.googleAdsSafe ? googleOnlyPixels(pixelCfg) : pixelCfg);
  }, [landing.id]);

  // 오버레이·풀스크린이 열린 동안 배경 스크롤을 잠가 iOS 에서 뒤 콘텐츠가 같이 밀리는 걸 막는다.
  useEffect(() => {
    if (!modalOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [modalOpen]);

  // 동적 요소(M8) 마커가 콘텐츠에 있으면 실시간 집계를 불러온다.
  const contentHtml = useMemo(
    () => landing.content.filter((b) => b.type === "HTML").map((b) => String(b.html || "")).join(" "),
    [landing],
  );
  const needsLive = contentHtml.includes("data-lp-live");
  const hasToast = contentHtml.includes('data-lp-live="recent-toast"');

  useEffect(() => {
    if (!needsLive || initialLive) return; // 서버가 이미 값을 내려줬으면 다시 안 부른다
    getLandingLive(landing.id).then(setLive).catch(() => {});
  }, [needsLive, landing.id, initialLive]);

  // 실시간 값 반영: data-lp-live 마커를 DOM 이 아니라 **HTML 문자열 자체**에서 치환한다(hydrateLiveMarkers).
  // SSR 이면 서버가 만드는 원본 HTML 에 이미 실제 숫자가 박히고, CSR 이면 live 가 갱신될 때
  // 이 컴포넌트가 다시 렌더되며 새 문자열이 HtmlBlock 에 그대로 전달된다 — 별도 DOM 조작이 필요 없다
  // (2026-09 Phase 3, docs/SSR-LANDING-PLAN.md §Phase 2·3 — 예전엔 querySelectorAll 로 DOM 만 고쳐써서
  // 크롤러가 받는 원본 HTML 에는 반영되지 않았다).

  // I6 고객 여정 추적: 스크롤 깊이(25/50/75/100%) 도달 + 체류시간/이탈. 공개 랜딩에서만 동작(에디터 미리보기는 이 컴포넌트를 쓰지 않음).
  useEffect(() => {
    const thresholds = [25, 50, 75, 100];
    const reached = new Set<number>();
    let maxScroll = 0;
    let ticking = false;
    let exited = false;
    const startedAt = Date.now();

    function scrollPercent(): number {
      const doc = document.documentElement;
      const scrollTop = window.scrollY || doc.scrollTop || 0;
      const viewport = window.innerHeight || doc.clientHeight || 0;
      const full = Math.max(doc.scrollHeight, doc.offsetHeight, 1);
      return Math.min(100, Math.max(0, Math.round(((scrollTop + viewport) / full) * 100)));
    }

    function checkThresholds() {
      ticking = false;
      const pct = scrollPercent();
      if (pct > maxScroll) maxScroll = pct;
      for (const t of thresholds) {
        if (pct >= t && !reached.has(t)) {
          reached.add(t);
          recordEvent({ landingPageId: landing.id, eventType: "scroll", scrollDepth: t });
        }
      }
    }

    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(checkThresholds);
    }

    function onExit() {
      if (exited) return;
      exited = true;
      const durationSec = Math.round((Date.now() - startedAt) / 1000);
      recordEventBeacon({ landingPageId: landing.id, eventType: "page_exit", durationSec, scrollDepth: maxScroll });
    }

    function onVisibilityChange() {
      if (document.visibilityState === "hidden") onExit();
    }

    checkThresholds(); // 스크롤 없이 뷰포트만으로 이미 도달한 깊이도 반영
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onExit);

    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onExit);
      onExit(); // 다른 랜딩으로 전환되는 언마운트도 이탈로 간주
    };
  }, [landing.id]);

  const formOf = (b: LandingBlock): FormDetail | undefined => {
    const fid = b.formId;
    return fid == null ? undefined : landing.forms[String(fid)];
  };

  // I5 자동 클릭 추적: 랜딩 콘텐츠의 이미지·버튼·링크 클릭을 자동 수집.
  // 폼 내부·오버레이·오버레이 CTA(form_open으로 별도 집계)는 제외해 중복을 막는다.
  function handleContentClick(e: React.MouseEvent) {
    const el = (e.target as HTMLElement | null)?.closest("a, button, img") as HTMLElement | null;
    if (!el) return;
    if (el.classList.contains("landing-cta")) return; // 오버레이 CTA = form_open
    if (el.closest(".landing-form-card, .landing-embed, .landing-overlay, .landing-fullscreen, form")) return; // 폼 내부 클릭 제외
    const tag = el.tagName.toLowerCase();
    let target =
      tag === "img"
        ? (el as HTMLImageElement).alt || "이미지"
        : (el.textContent || "").trim() || (el as HTMLAnchorElement).getAttribute?.("href") || tag;
    target = (target || tag).slice(0, 80);
    recordEvent({ landingPageId: landing.id, eventType: "click", target });
  }

  // 등장 애니메이션(2026-11-25) — 블록 `anim` 또는 HTML 안 `data-lp-anim` 을 쓰는 랜딩에만 켠다.
  // ⚠️ 콜백 ref + state 금지 — 마운트 직후 재렌더가 HTML 블록 내용을 다시 쓴다(AnimWrap.tsx useRevealAnimations 주석).
  const innerRef = useRef<HTMLDivElement>(null);
  const animOn = useMemo(() => usesAnimations(landing.content), [landing.content]);
  useRevealAnimations(innerRef, animOn);

  /** 블록 하나 렌더 — 등장 애니메이션 래퍼(withAnim)는 바깥에서 감싼다. */
  function renderBlock(b: LandingBlock, i: number): ReactNode {
    const ms = blockStyle(b);

    if (b.type === "IMAGE") {
      const url = b.url as string;
      return url ? <img key={i} className="landing-img" src={url} alt={(b.alt as string) || ""} style={ms} /> : null;
    }
    if (b.type === "TEXT") return <p key={i} className="landing-text" style={ms}>{(b.text as string) || ""}</p>;
    if (b.type === "HTML") {
      const raw = (b.html as string) || "";
      // "구글 광고용" 랜딩은 스크립트·iframe 을 먼저 제거한 뒤 실시간 마커를 채운다(§5-5, V41).
      const safe = landing.googleAdsSafe ? sanitizeHtml(raw) : raw;
      const html = live ? hydrateLiveMarkers(safe, live) : safe;
      return <HtmlBlock key={i} className="landing-html" style={ms} html={html} />;
    }
    if (b.type === "FORM") {
      const form = formOf(b);
      if (!form) return null;
      if (b.trigger === "overlay" || b.trigger === "fullscreen") {
        // 오버레이/풀스크린 CTA 버튼 색은 연결된 리드폼의 버튼 색(styleConfig.buttonColor)을 따라간다 —
        // 고정된 초록색 대신 리드폼 편집기에서 지정한 색과 일치해야 한다(블록에서 따로 지정하면 그 색).
        const btnStyle = resolveStyle(form);
        return floatingWrap(b, i,
          <LandingCtaButton key={i} block={b} baseColor={btnStyle.buttonColor} baseTextColor={btnStyle.buttonText} style={b.floating ? undefined : ms}
            onClick={() => {
              setOpenForm({ form, block: b });
              // I5: CTA(폼 열기) 클릭 기록 → 전환 퍼널 중간 단계 + 요소 클릭 통계
              recordEvent({ landingPageId: landing.id, formId: form.id, eventType: "form_open", target: (b.buttonLabel as string) || "신청하기" });
            }} />,
        );
      }
      return (
        <LandingFormCard key={i} block={b} style={ms}>
          <PublicFormView form={form} landingPageId={landing.id} trackingConfig={form.trackingConfig} />
        </LandingFormCard>
      );
    }
    if (b.type === "EMBED") {
      // 외부 폼 — 사용자가 일부러 넣은 임베드 코드라 '구글 광고용'이어도 그대로 둔다(사용자 결정 2026-10-20).
      const html = (b.html as string) || "";
      if (!html.trim()) return null;
      if (b.trigger === "overlay" || b.trigger === "fullscreen") {
        const open = b.trigger === "fullscreen" ? setFullscreenEmbed : setOverlayEmbed;
        return floatingWrap(b, i,
          <LandingCtaButton key={i} block={b} baseColor="#12b886" baseTextColor="#ffffff" style={b.floating ? undefined : ms}
            onClick={() => {
              open(allowIframeScroll(html));
              recordEvent({ landingPageId: landing.id, eventType: "form_open", target: (b.buttonLabel as string) || "신청하기" });
            }} />,
        );
      }
      return <HtmlBlock key={i} className="landing-embed" style={ms} html={html} />;
    }
    return null;
  }

  // 랜딩페이지 전체 배경 컬러(V43, styleConfig 아닌 랜딩 자체 설정) — 사용자 결정(2026-09-08):
  // "입력폼이 아니라 랜딩페이지 자체에 배경 컬러를 선택할 수 있게".
  // ⚠️ .landing-public 이 아니라 .landing-public-inner 에 적용해야 한다 — 모바일(≈375~480px,
  // 이 서비스 방문의 99%)에서는 inner 가 폭 100%·min-height:100vh 로 뷰포트 전체를 덮어버려서,
  // 바깥(.landing-public)만 칠하면 안쪽 흰 배경에 완전히 가려져 아무 것도 안 보이게 된다.
  const pageBg = resolveConceptBg(landing);

  return (
    <div className="landing-public" onClickCapture={handleContentClick}>
      {hasToast && live && <RecentToast recent={live.recent} />}
      <div ref={innerRef} className="landing-public-inner" style={pageBg ? { background: pageBg } : undefined}>
        {/* 등장 애니메이션 부팅 — SSR HTML 을 읽는 도중 실행돼 첫 페인트 전에 숨김을 켠다(lib/blockAnim.ts). 쓰는 랜딩에만. */}
        {animOn && <script dangerouslySetInnerHTML={{ __html: ANIM_BOOT_SCRIPT }} />}
        {landing.content.map((b, i) => withAnim(b, i, renderBlock(b, i)))}
      </div>

      {openForm?.block.trigger === "overlay" && (
        <div className="landing-overlay" onClick={() => setOpenForm(null)}>
          <div className="landing-overlay-card" {...landingFormProps(openForm.block)} onClick={(e) => e.stopPropagation()}>
            <button className="landing-overlay-close" type="button" onClick={() => setOpenForm(null)} aria-label="닫기">×</button>
            <PublicFormView form={openForm.form} landingPageId={landing.id} trackingConfig={openForm.form.trackingConfig} onSubmitted={() => { /* 완료 화면은 리드폼 내부에서 표시 */ }} />
          </div>
        </div>
      )}

      {openForm?.block.trigger === "fullscreen" && (
        <div className="landing-fullscreen" {...landingFormProps(openForm.block)}>
          <button className="landing-fullscreen-close" type="button" onClick={() => setOpenForm(null)} aria-label="닫기">×</button>
          <div className="landing-fullscreen-inner">
            <PublicFormView form={openForm.form} landingPageId={landing.id} trackingConfig={openForm.form.trackingConfig} onSubmitted={() => { /* 완료 화면은 리드폼 내부에서 표시 */ }} />
          </div>
        </div>
      )}

      {overlayEmbed != null && (
        <div className="landing-overlay" onClick={() => setOverlayEmbed(null)}>
          <div className="landing-overlay-card embed" onClick={(e) => e.stopPropagation()}>
            <button className="landing-overlay-close" type="button" onClick={() => setOverlayEmbed(null)} aria-label="닫기">×</button>
            <HtmlBlock className="landing-embed in-overlay" html={overlayEmbed} />
          </div>
        </div>
      )}

      {fullscreenEmbed != null && (
        <div className="landing-fullscreen">
          <button className="landing-fullscreen-close" type="button" onClick={() => setFullscreenEmbed(null)} aria-label="닫기">×</button>
          <div className="landing-fullscreen-inner embed">
            <HtmlBlock className="landing-embed in-fullscreen" html={fullscreenEmbed} />
          </div>
        </div>
      )}
    </div>
  );
}

/** 최근 신청자 토스트(우측 상단). 마스킹된 이름을 일정 간격으로 순환 표시(사회적 증거). */
function RecentToast({ recent }: { recent: { name: string; at: string }[] }) {
  const [idx, setIdx] = useState(0);
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (recent.length === 0) return;
    setShow(true);
    let i = 0;
    const timer = setInterval(() => {
      setShow(false);
      window.setTimeout(() => {
        i = (i + 1) % recent.length;
        setIdx(i);
        setShow(true);
      }, 300);
    }, 4000);
    return () => clearInterval(timer);
  }, [recent]);

  if (recent.length === 0) return null;
  const r = recent[idx] ?? recent[0];
  return (
    <div
      style={{
        position: "fixed",
        top: 16,
        right: 16,
        zIndex: 10000,
        background: "var(--surface, #fff)",
        color: "var(--text, #14161f)",
        border: "1px solid var(--border, #e2e5f2)",
        borderRadius: 12,
        boxShadow: "0 8px 24px rgba(0,0,0,.15)",
        padding: "10px 14px",
        fontSize: 13,
        maxWidth: 260,
        opacity: show ? 1 : 0,
        transform: show ? "translateY(0)" : "translateY(-8px)",
        transition: "opacity .3s, transform .3s",
        pointerEvents: "none",
      }}
    >
      🎉 <b>{r.name}</b>님이 방금 신청했어요
    </div>
  );
}

/** flow-root 안에 카드의 기존 상하 마진을 포함해 네 방향 여백을 모두 칠한다. */
export function LandingFormCard({ block, style, children }: {
  block: LandingBlock;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const card = <div className="landing-form-card" {...landingFormProps(block, style)}>{children}</div>;
  const backgroundColor = resolveConceptBg({ bgColor: block.formOuterBgColor });
  if (!backgroundColor) return card;
  return (
    <div className="landing-form-section" style={{ display: "flow-root", backgroundColor }}>
      {card}
    </div>
  );
}
