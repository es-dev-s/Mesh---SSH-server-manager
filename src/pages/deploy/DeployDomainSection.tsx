import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { DeploymentEntry } from "../../types/deploy";
import { findBoundProxyForEntry } from "../../types/deploy";
import type {
  CreateProxyResult,
  DnsInstructions,
  NginxProxyEntry,
  NginxProxyOverview,
} from "../../types/proxy";
import { PROTECTED_PROXY_DOMAINS } from "../../types/proxy";
import {
  checkDnsRequest,
  createProxyRequest,
  removeProxyRequest,
} from "../proxy/useProxyOverview";
import {
  buildFullDomain,
  normalizeSubdomain,
  suggestSubdomainFromAppName,
  validateCustomDomain,
  validateSubdomain,
  executableApplyCommands,
} from "../proxy/proxy-domain";
import { DnsInstructionsPanel } from "./DnsInstructionsPanel";

type DomainMode = "subdomain" | "custom";

type DeployDomainSectionProps = {
  entry: DeploymentEntry;
  displayName: string;
  proxyOverview: NginxProxyOverview | null;
  onRefreshProxy: () => Promise<void>;
  onOpenTerminal?: (commands: string[]) => void;
};

function findBoundProxy(entry: DeploymentEntry, overview: NginxProxyOverview | null) {
  return findBoundProxyForEntry(entry, overview);
}

function isProtectedDomain(domain: string) {
  return PROTECTED_PROXY_DOMAINS.some(
    (protectedDomain) => protectedDomain.toLowerCase() === domain.toLowerCase(),
  );
}

function buildDnsFromProxy(
  proxy: NginxProxyEntry,
  dnsIp: string,
  baseDomain: string,
): DnsInstructions {
  const domain = proxy.domain;
  let name = domain.split(".")[0] ?? domain;
  const base = baseDomain.toLowerCase();
  if (domain.toLowerCase() === base) name = "@";
  else if (domain.toLowerCase().endsWith(`.${base}`)) {
    name = domain.slice(0, -(base.length + 1));
  }
  return {
    domain,
    recordType: "A",
    name,
    ipv4: dnsIp,
    proxyStatus:
      "DNS only — disable CDN/proxy mode if your provider offers it (e.g. grey cloud in Cloudflare)",
    certbotCommand: `sudo certbot --nginx -d ${domain}`,
  };
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

export function DeployDomainSection({
  entry,
  displayName,
  proxyOverview,
  onRefreshProxy,
  onOpenTerminal,
}: DeployDomainSectionProps) {
  const baseDomain = proxyOverview?.baseDomain ?? "salesradar.live";
  const dnsIp = proxyOverview?.dnsIp ?? "";
  const serverHost = proxyOverview?.serverHost ?? "";

  const boundProxy = useMemo(
    () => findBoundProxy(entry, proxyOverview),
    [entry, proxyOverview],
  );

  const [mode, setMode] = useState<DomainMode>("subdomain");
  const [subdomain, setSubdomain] = useState("");
  const [customDomain, setCustomDomain] = useState("");
  const [websocketEnabled, setWebsocketEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [domainMessage, setDomainMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CreateProxyResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [dnsChecking, setDnsChecking] = useState(false);
  const [dnsResult, setDnsResult] = useState<string | null>(null);
  const [dnsResolved, setDnsResolved] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    if (!boundProxy && !subdomain) {
      setSubdomain(suggestSubdomainFromAppName(displayName || entry.appName));
    }
  }, [boundProxy, displayName, entry.appName, subdomain]);

  const fullDomain =
    mode === "subdomain" ? buildFullDomain(subdomain, baseDomain) : customDomain.trim().toLowerCase();

  const validationError =
    mode === "subdomain"
      ? subdomain.trim()
        ? validateSubdomain(subdomain, baseDomain)
        : "Choose a subdomain."
      : customDomain.trim()
        ? validateCustomDomain(customDomain)
        : "Enter your full domain.";

  const activeDns = result?.dns ?? (boundProxy ? buildDnsFromProxy(boundProxy, dnsIp, baseDomain) : null);

  async function handleCopy(label: string, value: string) {
    await copyText(value);
    setCopied(label);
    window.setTimeout(() => setCopied(null), 1500);
  }

  async function handleVerifyDns(domain: string, expectedIp: string) {
    if (!expectedIp) return;
    setDnsChecking(true);
    setDnsResult(null);
    try {
      const check = await checkDnsRequest(domain, expectedIp);
      setDnsResolved(check.resolved);
      setDnsResult(
        check.resolved
          ? `DNS is active — ${domain} resolves to ${expectedIp}.`
          : `Not ready yet. Expected ${expectedIp}, got ${check.addresses.join(", ") || "no A record"}.`,
      );
    } catch (err) {
      setDnsResolved(false);
      setDnsResult(err instanceof Error ? err.message : String(err));
    } finally {
      setDnsChecking(false);
    }
  }

  async function handleAddDomain() {
    if (validationError || !entry.port) return;
    if (isProtectedDomain(fullDomain)) {
      setError("This domain is protected and cannot be modified from Mesh.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setResult(null);
    setDnsResult(null);
    setDnsResolved(undefined);

    try {
      const created = await createProxyRequest(fullDomain, entry.port, websocketEnabled);
      setResult(created);
      if (!created.applied && onOpenTerminal) {
        onOpenTerminal(created.applyCommands);
      }
      await onRefreshProxy();
      if (created.dns.ipv4) {
        void handleVerifyDns(created.domain, created.dns.ipv4);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemoveDomain(proxy: NginxProxyEntry) {
    if (isProtectedDomain(proxy.domain)) return;
    if (
      !window.confirm(
        `Remove custom domain ${proxy.domain}? nginx mapping will be deleted; your app keeps running on port ${entry.port}.`,
      )
    ) {
      return;
    }
    setRemoving(true);
    setError(null);
    setDomainMessage(null);
    try {
      const removed = await removeProxyRequest(proxy.domain);
      setResult(null);
      await onRefreshProxy();
      if (!removed.removed && removed.applyCommands.length > 0 && onOpenTerminal) {
        onOpenTerminal(executableApplyCommands(removed.applyCommands));
        setError(removed.message);
      } else if (removed.removed) {
        setDomainMessage(removed.message);
      } else {
        setError(removed.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoving(false);
    }
  }

  if (!entry.port) {
    return (
      <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
          Custom domain
        </p>
        <p className="mt-2 text-[11px] text-neutral-500">
          Deploy and start the app first — Mesh needs a listening port before attaching a domain.
        </p>
      </div>
    );
  }

  if (boundProxy) {
    const publicUrl = `http://${boundProxy.domain}`;
    return (
      <div className="space-y-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
              Custom domain
            </p>
            <p className="mt-2 inline-flex items-center gap-2 text-[12px] text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {boundProxy.domain}
            </p>
            <p className="mt-1 font-mono text-[10px] text-neutral-500">
              → 127.0.0.1:{boundProxy.targetPort}
            </p>
          </div>
          {!isProtectedDomain(boundProxy.domain) ? (
            <button
              type="button"
              disabled={removing}
              onClick={() => void handleRemoveDomain(boundProxy)}
              className="inline-flex items-center gap-1 rounded-lg border border-red-500/20 px-2.5 py-1.5 text-[10px] font-medium text-red-300 hover:bg-red-500/10 disabled:opacity-50"
            >
              {removing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
              Remove
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void openUrl(publicUrl)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-1.5 text-[11px] font-medium text-neutral-200 hover:bg-white/[0.04]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open domain
          </button>
          <button
            type="button"
            onClick={() => void handleCopy("domain-url", publicUrl)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-1.5 text-[11px] font-medium text-neutral-200 hover:bg-white/[0.04]"
          >
            <Copy className="h-3.5 w-3.5" />
            {copied === "domain-url" ? "Copied" : "Copy URL"}
          </button>
        </div>

        {activeDns && dnsIp ? (
          <DnsInstructionsPanel
            dns={activeDns}
            dnsIp={dnsIp}
            serverHost={serverHost}
            dnsChecking={dnsChecking}
            dnsResult={dnsResult}
            dnsResolved={dnsResolved}
            copied={copied}
            onCopy={handleCopy}
            onVerifyDns={() => void handleVerifyDns(boundProxy.domain, dnsIp)}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
          Custom domain
        </p>
        <p className="mt-1 text-[11px] text-neutral-500">
          Map a public domain to port {entry.port} — nginx reverse proxy on this server.
        </p>
      </div>

      <div className="flex gap-1 rounded-lg border border-white/[0.06] bg-black/20 p-1">
        {(
          [
            ["subdomain", `Subdomain · ${baseDomain}`],
            ["custom", "Custom domain"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setMode(value)}
            className={[
              "flex-1 rounded-md px-2 py-1.5 text-[10px] font-semibold transition",
              mode === value
                ? "bg-white/[0.08] text-white"
                : "text-neutral-500 hover:text-neutral-300",
            ].join(" ")}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "subdomain" ? (
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
            Subdomain
          </span>
          <div className="mt-1.5 flex overflow-hidden rounded-xl border border-white/[0.08] bg-[#0c0c0d]">
            <input
              value={subdomain}
              onChange={(event) => setSubdomain(normalizeSubdomain(event.target.value))}
              placeholder="api"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent px-3 py-2.5 text-[13px] text-white outline-none"
            />
            <div className="flex items-center border-l border-white/[0.08] bg-white/[0.03] px-3 text-[12px] text-neutral-400">
              .{baseDomain}
            </div>
          </div>
        </label>
      ) : (
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
            Full domain
          </span>
          <input
            value={customDomain}
            onChange={(event) => setCustomDomain(event.target.value.toLowerCase())}
            placeholder="app.example.com"
            spellCheck={false}
            className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3 py-2.5 font-mono text-[13px] text-white outline-none focus:border-white/[0.16]"
          />
        </label>
      )}

      {validationError && (subdomain || customDomain) ? (
        <p className="text-[11px] text-red-300">{validationError}</p>
      ) : fullDomain ? (
        <p className="font-mono text-[11px] text-sky-300">{fullDomain}</p>
      ) : null}

      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5">
        <span className="text-[11px] text-neutral-300">WebSocket headers</span>
        <button
          type="button"
          role="switch"
          aria-checked={websocketEnabled}
          onClick={() => setWebsocketEnabled((value) => !value)}
          className={[
            "relative h-6 w-10 shrink-0 rounded-full transition",
            websocketEnabled ? "bg-sky-500/80" : "bg-white/10",
          ].join(" ")}
        >
          <span
            className={[
              "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition",
              websocketEnabled ? "left-[18px]" : "left-0.5",
            ].join(" ")}
          />
        </button>
      </label>

      {error ? (
        <p className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-[11px] text-red-200">
          {error}
        </p>
      ) : null}
      {domainMessage ? (
        <p className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
          {domainMessage}
        </p>
      ) : null}

      <button
        type="button"
        disabled={submitting || Boolean(validationError) || !fullDomain}
        onClick={() => void handleAddDomain()}
        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500/90 to-violet-500/90 px-4 py-2.5 text-[12px] font-semibold text-white hover:from-sky-400 hover:to-violet-400 disabled:cursor-not-allowed disabled:opacity-45"
      >
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
        Add domain & configure nginx
      </button>

      {result?.applied ? (
        <p className="text-[11px] text-emerald-300">{result.message}</p>
      ) : result && !result.applied ? (
        <p className="text-[11px] text-amber-200">
          nginx block staged — complete apply in the Server terminal if prompted.
        </p>
      ) : null}

      {result?.dns && dnsIp ? (
        <DnsInstructionsPanel
          dns={result.dns}
          dnsIp={dnsIp}
          serverHost={serverHost}
          dnsChecking={dnsChecking}
          dnsResult={dnsResult}
          dnsResolved={dnsResolved}
          copied={copied}
          onCopy={handleCopy}
          onVerifyDns={() => void handleVerifyDns(result.domain, result.dns.ipv4)}
        />
      ) : null}
    </div>
  );
}
