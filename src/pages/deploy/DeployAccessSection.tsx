import { openUrl } from "@tauri-apps/plugin-opener";
import { Copy, ExternalLink, Globe, Link2, Server } from "lucide-react";
import { useState } from "react";
import type { DeploymentAccess } from "../../types/deploy";

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

function UrlRow({
  rowId,
  label,
  hint,
  url,
  accent,
  icon: Icon,
  copiedKey,
  onCopy,
}: {
  rowId: string;
  label: string;
  hint: string;
  url: string;
  accent: "sky" | "violet";
  icon: typeof Globe;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
}) {
  const accentClass =
    accent === "violet"
      ? "border-violet-500/20 bg-violet-500/[0.06]"
      : "border-sky-500/20 bg-sky-500/[0.06]";
  const textClass = accent === "violet" ? "text-violet-200" : "text-sky-200";

  return (
    <div className={`rounded-xl border px-3.5 py-3 ${accentClass}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-400">
            <Icon className="h-3 w-3" />
            {label}
          </p>
          <code className={`mt-2 block break-all font-mono text-[12px] font-medium ${textClass}`}>
            {url}
          </code>
          <p className="mt-1.5 text-[10px] text-neutral-500">{hint}</p>
        </div>
        <div className="flex shrink-0 flex-col gap-1.5">
          <button
            type="button"
            onClick={() => void openUrl(url)}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-black/20 px-2.5 py-1.5 text-[10px] font-medium text-white hover:bg-white/[0.06]"
          >
            <ExternalLink className="h-3 w-3" />
            Open
          </button>
          <button
            type="button"
            onClick={() => void onCopy(rowId, url)}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/[0.1] bg-black/20 px-2.5 py-1.5 text-[10px] font-medium text-neutral-300 hover:bg-white/[0.06]"
          >
            <Copy className="h-3 w-3" />
            {copiedKey === rowId ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DeployAccessSection({
  access,
  runtimeOnline,
}: {
  access: DeploymentAccess;
  runtimeOnline: boolean;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  async function handleCopy(key: string, value: string) {
    await copyText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  }

  if (!runtimeOnline) {
    return (
      <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
          Access URLs
        </p>
        <p className="mt-2 text-[11px] text-neutral-500">
          Start the app via deploy or PM2 to get a direct server URL.
        </p>
      </div>
    );
  }

  if (!access.directUrl && !access.domainUrl) {
    return (
      <div className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] px-4 py-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-amber-200/80">
          Access URLs
        </p>
        <p className="mt-2 text-[11px] leading-relaxed text-amber-100/80">
          App is running in PM2 but no port was detected yet. Add{" "}
          <span className="font-mono text-amber-50">PORT=3000</span> to Env and redeploy, or
          refresh in a few seconds.
        </p>
        {access.serverHost ? (
          <p className="mt-2 font-mono text-[10px] text-neutral-400">
            Server: {access.serverHost}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-white/[0.08] bg-gradient-to-br from-white/[0.04] to-white/[0.01] px-4 py-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15">
          <Link2 className="h-3.5 w-3.5 text-sky-300" />
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-400">
            Access URLs
          </p>
          <p className="text-[10px] text-neutral-500">
            Direct server IP{access.domainUrl ? " and custom domain" : ""}
          </p>
        </div>
      </div>

      {access.directUrl ? (
        <UrlRow
          rowId="direct"
          label="Direct access"
          hint={`Server IP · port ${access.port ?? "?"}`}
          url={access.directUrl}
          accent="sky"
          icon={Server}
          copiedKey={copiedKey}
          onCopy={(key, value) => void handleCopy(key, value)}
        />
      ) : null}

      {access.domainUrl ? (
        <UrlRow
          rowId="domain"
          label="Custom domain"
          hint="Public URL via nginx reverse proxy"
          url={access.domainUrl}
          accent="violet"
          icon={Globe}
          copiedKey={copiedKey}
          onCopy={(key, value) => void handleCopy(key, value)}
        />
      ) : null}
    </div>
  );
}
