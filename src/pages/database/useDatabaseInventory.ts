import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  DatabaseInventory,
  PostgresProjectDetail,
  PostgresTablePreview,
  RedisProject,
  ServiceLogs,
  DatabaseServiceId,
} from "../../types/database";

const INVENTORY_REFRESH_MS = 30_000;

export function useDatabaseInventory() {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [inventory, setInventory] = useState<DatabaseInventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected) {
      setInventory(null);
      setError("Connect to the server before browsing databases.");
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const next = await invoke<DatabaseInventory>("fetch_database_inventory");
      if (!requestSequencer.current.isLatest(requestId)) return;
      setInventory(next);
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
    const timer = window.setInterval(() => void refresh(), INVENTORY_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isConnected, refresh]);

  return { inventory, loading, error, refresh, isConnected };
}

export async function fetchPostgresProjectRequest(
  database: string,
): Promise<PostgresProjectDetail> {
  return invoke<PostgresProjectDetail>("fetch_postgres_project", { database });
}

export async function fetchPostgresTablePreviewRequest(
  database: string,
  table: string,
): Promise<PostgresTablePreview> {
  return invoke<PostgresTablePreview>("fetch_postgres_table_preview", {
    database,
    table,
    limit: 25,
  });
}

export async function fetchRedisProjectRequest(dbIndex: number): Promise<RedisProject> {
  return invoke<RedisProject>("fetch_redis_project", { dbIndex });
}

export async function fetchServiceLogsRequest(
  serviceId: DatabaseServiceId,
): Promise<ServiceLogs> {
  return invoke<ServiceLogs>("fetch_service_logs", {
    serviceId,
    lines: 80,
  });
}
