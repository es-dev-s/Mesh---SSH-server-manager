import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import type {
  TransferDownloadInput,
  TransferProgress,
  TransferResult,
  TransferUploadInput,
} from "../../types/import";
import { TRANSFER_PROGRESS_EVENT } from "../../types/import";

export async function uploadToServerRequest(
  input: TransferUploadInput,
): Promise<TransferResult> {
  return invoke<TransferResult>("upload_to_server", { input });
}

export async function downloadFromServerRequest(
  input: TransferDownloadInput,
): Promise<TransferResult> {
  return invoke<TransferResult>("download_from_server", { input });
}

export function useImportTransferProgress(active: boolean) {
  const [progress, setProgress] = useState<TransferProgress | null>(null);

  const clear = useCallback(() => setProgress(null), []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void listen<TransferProgress>(TRANSFER_PROGRESS_EVENT, (event) => {
      if (!cancelled) setProgress(event.payload);
    });
    return () => {
      cancelled = true;
    };
  }, [active]);

  return { progress, clear };
}
