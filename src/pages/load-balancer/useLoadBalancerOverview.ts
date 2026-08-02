import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  CreateLbInput,
  LbApplyResult,
  LbDeleteResult,
  LbLiveStats,
  LbOverview,
  UpdateLbInput,
} from "../../types/load-balancer";

const LB_REFRESH_MS = 30_000;
const LB_LIVE_STATS_MS = 2_500;

export function useLoadBalancerOverview() {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [overview, setOverview] = useState<LbOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected) {
      setError("Connect to the server before managing load balancers.");
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const next = await invoke<LbOverview>("list_load_balancers");
      if (!requestSequencer.current.isLatest(requestId)) return;
      setOverview(next);
    } catch (err) {
      if (!requestSequencer.current.isLatest(requestId)) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestSequencer.current.isLatest(requestId)) {
        setLoading(false);
      }
    }
  }, [isConnected]);

  useEffect(() => {
    void refresh();
  }, [refresh, snapshot.sessionId]);

  useEffect(() => {
    if (!isConnected) return;
    const timer = window.setInterval(() => void refresh(), LB_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isConnected, refresh]);

  return { overview, loading, error, refresh, isConnected };
}

/** Poll ESTABLISHED TCP counts per LB / backend every ~2.5s. */
export function useLoadBalancerLiveStats(enabled: boolean) {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [stats, setStats] = useState<LbLiveStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected || !enabled) {
      setStats(null);
      return;
    }
    const requestId = requestSequencer.current.next();
    try {
      const next = await invoke<LbLiveStats>("get_load_balancer_stats");
      if (!requestSequencer.current.isLatest(requestId)) return;
      setStats(next);
      setError(null);
    } catch (err) {
      if (!requestSequencer.current.isLatest(requestId)) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [enabled, isConnected]);

  useEffect(() => {
    void refresh();
  }, [refresh, snapshot.sessionId]);

  useEffect(() => {
    if (!isConnected || !enabled) return;
    const timer = window.setInterval(() => void refresh(), LB_LIVE_STATS_MS);
    return () => window.clearInterval(timer);
  }, [enabled, isConnected, refresh]);

  return { stats, error, refresh };
}

export async function createLbRequest(input: CreateLbInput): Promise<LbApplyResult> {
  return invoke<LbApplyResult>("create_load_balancer", { input });
}

export async function updateLbRequest(input: UpdateLbInput): Promise<LbApplyResult> {
  return invoke<LbApplyResult>("update_load_balancer", { input });
}

export async function deleteLbRequest(slug: string): Promise<LbDeleteResult> {
  return invoke<LbDeleteResult>("delete_load_balancer", { slug });
}
