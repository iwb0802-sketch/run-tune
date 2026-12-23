/**
 * useTuningSession.ts
 * - 사용 중인 브라우저에 조율 세션 저장
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PIANO_KEYS } from "./usePitchDetector";

export interface BaselineTake {
  id: string;
  audioId: string;
  frequency: number;
  cents: number;
  confidence: number;
  frameCount: number;
  capturedAt: number;
}

export interface KeyBaseline {
  frequency: number;      // 여러 기준 타건의 대표 주파수
  cents: number;          // 평균율 기준 대표 절대 cents
  toleranceCents: number; // 재타건을 "기준 일치"로 볼 허용 범위
  createdAt: number;
  takes: BaselineTake[];
}

export interface KeyMeasurement {
  keyIndex: number;
  cents: number;          // 스트로브 1회 자동 저장값 (파란 점)
  strobeCents?: number;   // 스트로브 2회 평균값 (주황 삼각형) - 수동 저장
  strobe1?: number;       // 스트로브 1회값 (cents와 동일, 평균 계산용)
  strobe2?: number;       // 스트로브 2회값
  autoCentsRef?: number;  // 자동 피치 참고값 (그래프에 찍히지 않음)
  baseline?: KeyBaseline; // 녹음 기반 고정 기준점
  frequency: number;
  measuredAt: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function buildBaseline(takes: BaselineTake[]): KeyBaseline {
  const frequency = median(takes.map((take) => take.frequency));
  const cents = Math.round(median(takes.map((take) => take.cents)) * 10) / 10;
  const medianDeviation = median(takes.map((take) => Math.abs(take.cents - cents)));
  // 미세한 분석 흔들림은 숨기되, 과도하게 넓어져 실제 편차를 놓치지 않도록 제한한다.
  const toleranceCents = Math.min(8, Math.max(1.5, Math.round((medianDeviation * 2 + 0.8) * 10) / 10));

  return { frequency, cents, toleranceCents, createdAt: Date.now(), takes };
}
export interface TuningSession { id: string; name: string; createdAt: number; measurements: Record<number, KeyMeasurement>; }

const STORAGE_KEY = "piano_tuning_sessions_v2";
const MAX_SESSIONS = 10;

function loadLocal(): TuningSession[] { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); } catch { return []; } }
function saveLocal(sessions: TuningSession[]) { localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions)); }

export function useTuningSession() {
  const [sessions, setSessions] = useState<TuningSession[]>(() => loadLocal());
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<number[]>([]);
  // 최신 activeSessionId를 ref로 유지 → 클로저 stale 문제 방지
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  useEffect(() => { activeSessionIdRef.current = activeSessionId; }, [activeSessionId]);

  const activeSession = sessions.find(s => s.id === activeSessionId) ?? null;

  useEffect(() => { saveLocal(sessions); }, [sessions]);

  const createSession = useCallback(async (name?: string) => {
    const now = Date.now();
    const sessionName = name || `조율 ${new Date(now).toLocaleDateString("ko-KR")} ${new Date(now).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}`;
    const session: TuningSession = { id: now.toString(36) + Math.random().toString(36).slice(2, 6), name: sessionName, createdAt: now, measurements: {} };
    setSessions(prev => { const u = [session, ...prev].slice(0, MAX_SESSIONS); saveLocal(u); return u; });
    activeSessionIdRef.current = session.id;
    setActiveSessionId(session.id); setUndoStack([]);
    return session;
  }, []);

  const deleteSession = useCallback(async (id: string) => {
    setSessions(prev => { const u = prev.filter(s => s.id !== id); saveLocal(u); return u; });
    setActiveSessionId(prev => prev === id ? null : prev);
  }, []);

  // 자동 피치 참고값만 저장 (그래프에 찍히지 않음)
  const recordMeasurement = useCallback((keyIndex: number, cents: number, frequency: number) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    setSessions(prev => {
      const u = prev.map(s => {
        if (s.id !== sid) return s;
        const existing = s.measurements[keyIndex];
        const updated = existing
          ? { ...existing, autoCentsRef: cents }
          : { keyIndex, cents: 0, autoCentsRef: cents, frequency, measuredAt: Date.now() };
        return { ...s, measurements: { ...s.measurements, [keyIndex]: updated } };
      });
      saveLocal(u);
      return u;
    });
  }, []);

  /**
   * 스트로브 저장:
   * - 1회: cents(파란 점)에 자동 저장 + strobe1 기록
   * - 2회(수동): strobe1+strobe2 평균 계산 → strobeCents(주황 삼각형)에 저장
   */
  const addBaselineTake = useCallback((keyIndex: number, take: BaselineTake) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;

    setSessions(prev => {
      const u = prev.map(session => {
        if (session.id !== sid) return session;
        const existing = session.measurements[keyIndex];
        const priorTakes = existing?.baseline?.takes ?? [];
        // 최근 5회의 깨끗한 기준 타건으로 대표값을 계속 갱신한다.
        const takes = [...priorTakes, take].slice(-5);
        const baseline = buildBaseline(takes);
        const updated: KeyMeasurement = {
          ...(existing || { keyIndex, measuredAt: Date.now() }),
          keyIndex,
          cents: baseline.cents,
          frequency: baseline.frequency,
          baseline,
          measuredAt: Date.now(),
        };
        return { ...session, measurements: { ...session.measurements, [keyIndex]: updated } };
      });
      saveLocal(u);
      return u;
    });
  }, []);

  const clearKeyBaseline = useCallback((keyIndex: number) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;

    setSessions(prev => {
      const u = prev.map(session => {
        if (session.id !== sid) return session;
        const existing = session.measurements[keyIndex];
        if (!existing?.baseline) return session;
        const { baseline: _baseline, ...withoutBaseline } = existing;
        return { ...session, measurements: { ...session.measurements, [keyIndex]: withoutBaseline } };
      });
      saveLocal(u);
      return u;
    });
  }, []);

  const recordStrobeMeasurement = useCallback((keyIndex: number, strobeCents: number) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    setSessions(prev => {
      const u = prev.map(s => {
        if (s.id !== sid) return s;
        const existing = s.measurements[keyIndex];
        let updated: KeyMeasurement;
        if (!existing || existing.cents === 0 || !existing.strobe1) {
          updated = {
            ...(existing || { keyIndex, frequency: 0, measuredAt: Date.now() }),
            cents: strobeCents,
            strobe1: strobeCents,
            measuredAt: Date.now(),
          };
        } else {
          const avg = Math.round(((existing.strobe1 ?? strobeCents) + strobeCents) / 2 * 10) / 10;
          updated = {
            ...existing,
            strobe2: strobeCents,
            strobeCents: avg,
            measuredAt: Date.now(),
          };
        }
        return { ...s, measurements: { ...s.measurements, [keyIndex]: updated } };
      });
      saveLocal(u);
      return u;
    });
    setUndoStack(prev => [...prev, keyIndex]);
  }, []);

  const undoLastMeasurement = useCallback(() => {
    if (undoStack.length === 0 || !activeSessionId) return null;
    const last = undoStack[undoStack.length - 1];
    setUndoStack(prev => prev.slice(0, -1));
    setSessions(prev => {
      const u = prev.map(s => { if (s.id !== activeSessionId) return s; const m = { ...s.measurements }; delete m[last]; return { ...s, measurements: m }; });
      saveLocal(u);
      return u;
    });
    return last;
  }, [activeSessionId, undoStack]);

  const clearAllMeasurements = useCallback(() => {
    if (!activeSessionId) return;
    setSessions(prev => { const u = prev.map(s => s.id === activeSessionId ? { ...s, measurements: {} } : s); saveLocal(u); return u; });
    setUndoStack([]);
  }, [activeSessionId]);

  const renameSession = useCallback(async (id: string, name: string) => {
    setSessions(prev => { const u = prev.map(s => s.id === id ? { ...s, name } : s); saveLocal(u); return u; });
  }, []);

  const importSession = useCallback((session: TuningSession) => {
    const newSession = { ...session, id: session.id + "_" + Date.now().toString(36) };
    setSessions(prev => { const u = [newSession, ...prev]; saveLocal(u); return u; });
    setActiveSessionId(newSession.id);
    return newSession;
  }, []);

  const chartData = PIANO_KEYS.map((key, i) => {
    const m = activeSession?.measurements[i];
    // 우선순위: 스트로브(cents) > 자동 피치 참고값(autoCentsRef)
    const mainCents = m
      ? (m.cents !== 0 ? m.cents : (m.autoCentsRef ?? null))
      : null;
    return { keyNumber: key.keyNumber, keyIndex: i, noteName: key.noteName, octave: key.octave, isBlack: key.isBlack, cents: mainCents, strobeCents: m?.strobeCents ?? null, measured: !!m && mainCents !== null };
  });

  const measuredCount = activeSession ? Object.keys(activeSession.measurements).length : 0;

  return { sessions, activeSession, activeSessionId, setActiveSessionId, createSession, deleteSession, recordMeasurement, addBaselineTake, clearKeyBaseline, recordStrobeMeasurement, undoLastMeasurement, undoStack, clearAllMeasurements, renameSession, importSession, chartData, measuredCount };
}
