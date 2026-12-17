"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { FormBlock } from "../api/client";
import { stepAnswerType } from "../lib/fieldTypes";

export function blockedMessage(block: FormBlock | undefined, index: number | undefined) {
  if (!block || index == null || stepAnswerType(block) !== "single") return "";
  const options = block.content?.options as { blockMessage?: string }[] | undefined;
  const text = options?.[index]?.blockMessage;
  return typeof text === "string" ? text.trim() : "";
}

// 선택 직후와 '다음' 버튼 양쪽에서 검사한다. 빠르게 다른 카드를 눌렀을 때 예약된 이동도 취소한다.
export function useChoiceNotice(timer: RefObject<ReturnType<typeof setTimeout> | null>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState("");
  const textId = useId();

  useEffect(() => {
    if (message) dialog.current?.showModal();
  }, [message]);

  function stopIfBlocked(block: FormBlock | undefined, index: number | undefined) {
    const text = blockedMessage(block, index);
    if (!text) return false;
    if (timer.current != null) clearTimeout(timer.current);
    timer.current = null;
    setMessage(text);
    return true;
  }

  const notice = message && (
    <dialog className="sfr-notice" ref={dialog} onClose={() => setMessage("")} aria-label="선택 안내" aria-describedby={textId}>
      <div id={textId}>
        <strong>{message}</strong>
        <p>잘못 입력하셨다면 다시 선택해주세요.</p>
      </div>
      <button type="button" className="btn" onClick={() => dialog.current?.close()}>다시 선택하기</button>
    </dialog>
  );
  return { stopIfBlocked, notice };
}
