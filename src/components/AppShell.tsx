import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { useUiPersistence } from "../hooks/useUiPersistence";
import { useSshMonitor } from "../hooks/useSshMonitor";
import { MainContent } from "./MainContent";
import { Sidebar } from "./sidebar/Sidebar";
import { TitleBar } from "./TitleBar";

function OtaBanner() {
  const [msg, setMsg] = useState<{ kind: string; message: string } | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<{ kind: string; version: string; message: string }>(
      "ota://status",
      (event) => setMsg(event.payload),
    ).then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, []);

  if (!msg) return null;

  return (
    <div
      className={[
        "fixed bottom-4 right-4 z-[9999] max-w-sm rounded-2xl border px-4 py-3 shadow-2xl",
        msg.kind === "restarting"
          ? "border-sky-400/30 bg-sky-950/90 text-sky-200"
          : "border-white/[0.1] bg-[#1c1c1e]/95 text-neutral-200",
      ].join(" ")}
    >
      <p className="text-[12px] font-semibold">
        {msg.kind === "restarting" ? "🔄 Update ready" : "⬇️ Updating Mesh"}
      </p>
      <p className="mt-0.5 text-[11px] text-neutral-400">{msg.message}</p>
    </div>
  );
}

export function AppShell() {
  useSshMonitor();
  useUiPersistence();

  return (
    <div className="flex h-screen w-screen overflow-hidden flex-col bg-[#111111] text-[#f8f9fa]">
      <TitleBar />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        <MainContent />
      </div>

      <OtaBanner />
    </div>
  );
}
