import { invoke } from "@tauri-apps/api/core";
import { Lock, ServerCog } from "lucide-react";
import { useEffect, useState } from "react";
import { loadStoreValue, saveStoreValue, STORE_KEYS } from "../../lib/persistence";
import type { ProvisionResult, ServerManifest } from "../../types/provision";
import { LogTerminal } from "../ui/LogTerminal";
import { Modal } from "../ui/Modal";
import { ModulePrimaryButton, ModuleSecondaryButton } from "../ui/PageModule";

async function exportServerManifestRequest(): Promise<ServerManifest> {
  return invoke<ServerManifest>("export_server_manifest");
}

async function fullConfigServerRequest(
  replayManifest: boolean,
  manifest: ServerManifest | null,
  sudoPassword?: string | null,
): Promise<ProvisionResult> {
  return invoke<ProvisionResult>("full_config_server", {
    replayManifest,
    manifest,
    sudoPassword: sudoPassword ?? null,
  });
}

function formatStepLines(result: ProvisionResult | null): string[] {
  if (!result) return [];
  return result.steps.map((step) => {
    const mark = step.success ? "✓" : "✗";
    return `${mark} ${step.label} — ${step.detail}`;
  });
}

export function FullConfigServerModal({
  open,
  onClose,
  isConnected,
}: {
  open: boolean;
  onClose: () => void;
  isConnected: boolean;
}) {
  const [manifest, setManifest] = useState<ServerManifest | null>(null);
  const [replayManifest, setReplayManifest] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProvisionResult | null>(null);
  const [sudoPassword, setSudoPassword] = useState("");
  const [pendingSudo, setPendingSudo] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadStoreValue<ServerManifest>(STORE_KEYS.serverManifest).then((saved) => {
      if (!cancelled && saved) setManifest(saved);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setSudoPassword("");
      setPendingSudo(false);
      setLogLines([]);
      setResult(null);
      setError(null);
    }
  }, [open]);

  const manifestSummary = manifest
    ? `${manifest.deployments.length} apps · ${manifest.proxies.length} proxies from ${manifest.sourceHost}`
    : "No saved manifest yet";

  async function handleSaveManifest() {
    if (!isConnected) {
      setError("Connect to your server first.");
      return;
    }
    setExporting(true);
    setError(null);
    try {
      const exported = await exportServerManifestRequest();
      await saveStoreValue(STORE_KEYS.serverManifest, exported);
      setManifest(exported);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  async function runFullConfig(withSudoPassword?: string) {
    if (!isConnected) {
      setError("Connect to your server first.");
      return;
    }
    setRunning(true);
    setError(null);
    if (!withSudoPassword) {
      setResult(null);
      setLogLines([]);
    }
    try {
      const payload = await fullConfigServerRequest(
        replayManifest,
        replayManifest ? manifest : null,
        withSudoPassword ?? null,
      );
      setResult(payload);
      setLogLines((previous) => {
        const next = formatStepLines(payload);
        return previous.length > 0 ? [...previous, "", ...next] : next;
      });
      setPendingSudo(payload.needsSudoPassword);
      if (payload.needsSudoPassword) {
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingSudo(false);
    } finally {
      setRunning(false);
    }
  }

  async function handleFullConfig() {
    setPendingSudo(false);
    setSudoPassword("");
    await runFullConfig();
  }

  async function handleContinueWithSudo() {
    if (!sudoPassword.trim()) {
      setError("Enter your sudo password to continue.");
      return;
    }
    await runFullConfig(sudoPassword);
  }

  const showSudoModule = pendingSudo && !running;
  const terminalLines =
    running && logLines.length === 0
      ? ["Starting server bootstrap…", "Installing packages and configuring PM2…"]
      : logLines;

  return (
    <Modal
      open={open}
      onClose={() => !running && onClose()}
      title="Full config server"
      description="Install git, nginx, Node.js, PM2, and Mesh directories on the connected host."
      widthClassName="max-w-2xl"
    >
      <div className="space-y-4">
        <p className="text-[12px] text-neutral-500">{manifestSummary}</p>

        <div className="flex flex-wrap gap-2">
          <ModuleSecondaryButton
            onClick={() => void handleSaveManifest()}
            disabled={!isConnected || exporting || running}
            loading={exporting}
          >
            Save manifest
          </ModuleSecondaryButton>
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
          <input
            type="checkbox"
            checked={replayManifest}
            onChange={(event) => setReplayManifest(event.target.checked)}
            disabled={running}
            className="mt-0.5"
          />
          <span className="text-[12px] leading-relaxed text-neutral-400">
            Replay saved manifest after bootstrap (deploy apps + recreate nginx proxies)
          </span>
        </label>

        {showSudoModule ? (
          <section className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-200">
                <Lock className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <p className="text-[13px] font-semibold text-amber-100">Sudo password required</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-amber-200/80">
                    This server does not have passwordless sudo. Enter your sudo password and Mesh
                    will continue bootstrap and manifest replay from here.
                  </p>
                </div>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-wide text-amber-200/70">
                    Sudo password
                  </span>
                  <input
                    type="password"
                    value={sudoPassword}
                    onChange={(event) => setSudoPassword(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void handleContinueWithSudo();
                    }}
                    autoFocus
                    placeholder="Enter sudo password"
                    className="w-full rounded-xl border border-amber-500/20 bg-black/20 px-3 py-2.5 text-[13px] text-white outline-none ring-amber-400/30 placeholder:text-neutral-500 focus:ring-2"
                  />
                </label>
                <ModulePrimaryButton
                  onClick={() => void handleContinueWithSudo()}
                  disabled={!sudoPassword.trim() || running}
                  loading={running}
                  icon={ServerCog}
                >
                  Continue with sudo password
                </ModulePrimaryButton>
              </div>
            </div>
          </section>
        ) : null}

        {error ? (
          <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-[12px] text-red-300">
            {error}
          </p>
        ) : null}

        {(running || result) && (
          <LogTerminal
            lines={terminalLines}
            title="Configuration log"
            subtitle={result?.message}
            active={running}
            maxHeight={240}
          />
        )}

        {result && !showSudoModule ? (
          <div
            className={[
              "rounded-xl border px-4 py-3 text-[12px]",
              result.success
                ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-200"
                : "border-amber-500/20 bg-amber-500/10 text-amber-200",
            ].join(" ")}
          >
            {result.message}
            {result.manualCommands ? (
              <pre className="mt-3 overflow-x-auto rounded-lg bg-black/30 p-3 font-mono text-[11px] text-neutral-300">
                {result.manualCommands}
              </pre>
            ) : null}
          </div>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <ModuleSecondaryButton onClick={onClose} disabled={running}>
            Close
          </ModuleSecondaryButton>
          {!showSudoModule ? (
            <ModulePrimaryButton
              onClick={() => void handleFullConfig()}
              disabled={!isConnected || running}
              loading={running}
              icon={ServerCog}
            >
              Run full config
            </ModulePrimaryButton>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

export function FullConfigServerButton({
  isConnected,
  variant = "row",
}: {
  isConnected: boolean;
  variant?: "row" | "inline";
}) {
  const [open, setOpen] = useState(false);

  if (variant === "inline") {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={!isConnected}
          className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-2 text-[12px] font-semibold text-neutral-200 transition-colors hover:bg-white/[0.06] disabled:opacity-40"
        >
          <ServerCog className="h-4 w-4" />
          Full config server
        </button>
        <FullConfigServerModal open={open} onClose={() => setOpen(false)} isConnected={isConnected} />
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!isConnected}
        className="group flex w-full items-center gap-3 rounded-xl border border-white/[0.05] bg-white/[0.02] px-4 py-3.5 text-left transition-all hover:border-white/[0.1] hover:bg-white/[0.04] disabled:opacity-40"
      >
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] ring-1 ring-white/[0.05]">
          <ServerCog className="h-[17px] w-[17px] text-neutral-300" strokeWidth={1.75} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold text-white">Full config server</p>
          <p className="mt-0.5 text-[12px] text-neutral-500">
            Bootstrap git, nginx, Node, PM2 on a new host
          </p>
        </div>
      </button>
      <FullConfigServerModal open={open} onClose={() => setOpen(false)} isConnected={isConnected} />
    </>
  );
}
