import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import type { DeployUploadProgress } from "../../types/deploy";

export const DEPLOY_UPLOAD_PROGRESS_EVENT = "deploy://upload-progress";

export function useDeployUploadProgress(active: boolean) {
  const [progress, setProgress] = useState<DeployUploadProgress | null>(null);

  const clear = useCallback(() => setProgress(null), []);

  useEffect(() => {
    if (!active) return;

    let cancelled = false;
    void listen<DeployUploadProgress>(DEPLOY_UPLOAD_PROGRESS_EVENT, (event) => {
      if (cancelled) return;
      setProgress(event.payload);
    });

    return () => {
      cancelled = true;
    };
  }, [active]);

  return { progress, clear };
}
