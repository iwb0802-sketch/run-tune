import { useEffect, useRef } from "react";

export type WatchSection = "middle" | "lower" | "upper";

export interface WatchState {
  section: WatchSection;
  canChangeSection: boolean;
  keyIndex: number;
  keyNumber: number;
  note: string;
  liveCents: number | null;
  finalCents: number | null;
  recommendedCents: number | null;
  deviation: number | null;
  listening: boolean;
  canPrev: boolean;
  canNext: boolean;
  /** AUTO 자동 건반 판별 중이면 워치에서 건반/구간을 바꾸지 않는다. */
  autoTarget: boolean;
  /** 현재 세션의 A4(49번) 등록값. 워치 추천값 기준. */
  a4Cents: number | null;
  /** 이전 워치 앱과의 호환 필드. 로그인 없는 웹에서는 null. */
  account: string | null;
  /** 휴대폰 "현재 책정된 센트값"(새 책정값 → 이전 등록값 → 최근 등록값). */
  assignedCents?: number | null;
  assignedLabel?: string;
  assignedKeyNumber?: number;
  assignedNote?: string;
  /** 이 상태를 보내는 측정 방식(페이지). 없으면 복합2(/composite2). 워치 설정 "측정 방식"과 비교한다. */
  engine?: WatchEngine;
}

export type WatchEngine = "composite2" | "composite2-1";

export interface WatchActions {
  prev: () => void;
  next: () => void;
  setSection: (section: WatchSection) => void;
  goToKey: (keyIndex: number) => void;
  /** 복합2 / 복합2-1 구간별 건반 순서(둘 다 같다). */
  sectionOrders: Record<WatchSection, number[]>;
}

declare global {
  interface Window {
    RunTuneWatch?: { postMessage: (message: string) => void };
  }
}

export const WATCH_PROTOCOL = 3;

/** Native WebView bridge only. No server, mic, or detection changes. */
export function useWatchBridge(enabled: boolean, state: WatchState, actions: WatchActions) {
  const current = useRef({ state, actions });
  current.current = { state, actions };
  useEffect(() => {
    if (!enabled) return;
    const send = (message: unknown) => window.RunTuneWatch?.postMessage(JSON.stringify(message));
    const publish = () => send({ type: "state", ...current.current.state, sentAt: Date.now(), protocol: WATCH_PROTOCOL });
    const seen = new Set<string>();
    const onCommand = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!detail || typeof detail.id !== "string" || detail.id.length < 1 || detail.id.length > 80) return;
      if (seen.has(detail.id)) return;
      seen.add(detail.id);
      if (seen.size > 100) seen.delete(seen.values().next().value!);
      const { state: s, actions: a } = current.current;

      if (detail.action === "activate") {
        // 공개 웹에는 계정 토큰이 없다. 기존 휴대폰 앱에는 명시적으로 응답한다.
        send({ type: "auth", id: detail.id, accessToken: null });
        return;
      }

      const validSection = ["middle", "lower", "upper"].includes(detail.section);
      const free = s.canChangeSection && !s.autoTarget;
      let allowed = false;
      if (detail.action === "prev") allowed = free && s.canPrev;
      else if (detail.action === "next") allowed = free && s.canNext;
      else if (detail.action === "section") allowed = free && validSection && detail.section !== s.section;
      else if (detail.action === "goto") {
        allowed = free && validSection && Number.isInteger(detail.keyIndex)
          && a.sectionOrders[detail.section as WatchSection].includes(detail.keyIndex);
      }
      if (allowed) {
        if (detail.action === "prev") a.prev();
        else if (detail.action === "next") a.next();
        else if (detail.action === "section") a.setSection(detail.section);
        else if (detail.section !== s.section || detail.keyIndex !== s.keyIndex) a.goToKey(detail.keyIndex);
      }
      send({ type: "ack", id: detail.id, accepted: allowed });
    };
    window.addEventListener("runtune-watch-command", onCommand);
    publish();
    const timer = window.setInterval(publish, 250);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("runtune-watch-command", onCommand);
      send({ type: "state", listening: false, unavailable: true, sentAt: Date.now(), protocol: WATCH_PROTOCOL });
    };
  }, [enabled]);
}
