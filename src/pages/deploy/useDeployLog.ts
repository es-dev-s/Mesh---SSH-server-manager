import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";

export const DEPLOY_LOG_EVENT = "deploy://log";

export type DeployLogLine = {
  chunk: string;
  stderr: boolean;
};

export function useDeployLog(active: boolean) {
  const [lines, setLines] = useState<string[]>([]);

  const clear = useCallback(() => setLines([]), []);

  const append = useCallback((line: string, stderr: boolean) => {
    const prefix = stderr ? "stderr: " : "";
    setLines((prev) => [...prev, `${prefix}${line}`]);
  }, []);

  useEffect(() => {
    if (!active) return;

    let cancelled = false;
    void listen<DeployLogLine>(DEPLOY_LOG_EVENT, (event) => {
      if (cancelled) return;
      append(event.payload.chunk, event.payload.stderr);
    });

    return () => {
      cancelled = true;
    };
  }, [active, append]);

  return { lines, clear, append };
}
