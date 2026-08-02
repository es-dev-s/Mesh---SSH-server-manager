import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  InstallServerAppResult,
  InstallableAppId,
  ServerAppsOverview,
} from "../../types/apps";

const APPS_REFRESH_MS = 30_000;

export async function installServerAppRequest(
  appId: InstallableAppId,
  sudoPassword?: string,
): Promise<InstallServerAppResult> {
  return invoke<InstallServerAppResult>("install_server_app", {
    input: {
      appId,
      sudoPassword: sudoPassword?.trim() || null,
    },
  });
}

export function useServerApps() {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [overview, setOverview] = useState<ServerAppsOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected) {
      setOverview(null);
      setError("Connect to your Linux server in Settings before scanning apps.");
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const next = await invoke<ServerAppsOverview>("scan_server_apps");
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
    const timer = window.setInterval(() => void refresh(), APPS_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isConnected, refresh]);

  return { overview, loading, error, refresh, isConnected };
}
