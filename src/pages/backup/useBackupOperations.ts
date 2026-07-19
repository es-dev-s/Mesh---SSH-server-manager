import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  BackupListResult,
  BackupOperationResult,
  CreateDbBackupInput,
  MigratePostgresInput,
  RestoreDbBackupInput,
} from "../../types/backup";
import type { DatabaseInventory } from "../../types/database";

export function useBackupOperations() {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [backups, setBackups] = useState<BackupListResult | null>(null);
  const [inventory, setInventory] = useState<DatabaseInventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected) {
      setBackups(null);
      setInventory(null);
      setError("Connect to the server before managing backups.");
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const [nextBackups, nextInventory] = await Promise.all([
        invoke<BackupListResult>("list_db_backups"),
        invoke<DatabaseInventory>("fetch_database_inventory"),
      ]);
      if (!requestSequencer.current.isLatest(requestId)) return;
      setBackups(nextBackups);
      setInventory(nextInventory);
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

  return { backups, inventory, loading, error, refresh, isConnected };
}

export async function createDbBackupRequest(
  input: CreateDbBackupInput,
): Promise<BackupOperationResult> {
  return invoke<BackupOperationResult>("create_db_backup", { input });
}

export async function restoreDbBackupRequest(
  input: RestoreDbBackupInput,
): Promise<BackupOperationResult> {
  return invoke<BackupOperationResult>("restore_db_backup", { input });
}

export async function migratePostgresqlRequest(
  input: MigratePostgresInput,
): Promise<BackupOperationResult> {
  return invoke<BackupOperationResult>("migrate_postgresql", { input });
}
