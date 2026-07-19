import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type { DatabaseOverview } from "../../types/database";

const DATABASE_REFRESH_MS = 30_000;

export function useDatabaseOverview() {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [overview, setOverview] = useState<DatabaseOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected) {
      setOverview(null);
      setError("Connect to the server before checking databases.");
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const next = await invoke<DatabaseOverview>("scan_server_databases");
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
    const timer = window.setInterval(() => void refresh(), DATABASE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isConnected, refresh]);

  return { overview, loading, error, refresh, isConnected };
}
