import { CheckCircle2, Copy, Globe, Loader2 } from "lucide-react";
import type { DnsInstructions } from "../../types/proxy";

type DnsInstructionsPanelProps = {
  dns: DnsInstructions;
  dnsIp: string;
  serverHost: string;
  dnsChecking?: boolean;
  dnsResult?: string | null;
  dnsResolved?: boolean;
  copied?: string | null;
  onCopy?: (label: string, value: string) => void;
  onVerifyDns?: () => void;
};

export function DnsInstructionsPanel({
  dns,
  dnsIp,
  serverHost,
  dnsChecking = false,
  dnsResult = null,
  dnsResolved,
  copied,
  onCopy,
  onVerifyDns,
}: DnsInstructionsPanelProps) {
  const showIpNote = serverHost && dnsIp && serverHost !== dnsIp;

  return (
    <div className="rounded-xl border border-sky-500/20 bg-sky-500/[0.06] px-4 py-3">
      <div className="flex items-start gap-2">
        <Globe className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-white">Configure DNS at your provider</p>
          <p className="mt-1 text-[11px] leading-relaxed text-neutral-400">
            Add the record below where you manage DNS for{" "}
            <span className="font-mono text-neutral-300">{dns.domain}</span>. Propagation can take a
            few minutes up to 48 hours.
          </p>

          {showIpNote ? (
            <p className="mt-2 text-[10px] text-neutral-500">
              Server SSH host is <span className="font-mono text-neutral-400">{serverHost}</span>.
              Public traffic should point to{" "}
              <span className="font-mono text-neutral-400">{dnsIp}</span>
              {serverHost !== dnsIp ? " (set SERVER_DNS_IP in Settings or .env if different)" : ""}.
            </p>
          ) : null}

          <div className="mt-3 overflow-hidden rounded-xl border border-white/[0.06]">
            <div className="grid grid-cols-[88px_1fr] gap-px bg-white/[0.06] text-[11px]">
              {[
                ["Type", dns.recordType],
                ["Name / Host", dns.name],
                ["Value / Points to", dns.ipv4],
                ["Proxy mode", dns.proxyStatus],
              ].map(([label, value]) => (
                <div key={label} className="contents">
                  <div className="bg-[#111113] px-3 py-2.5 font-semibold text-neutral-500">
                    {label}
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-[#111113] px-3 py-2.5 font-mono text-[10px] text-neutral-200">
                    <span className="break-all">{value}</span>
                    {onCopy && label === "Value / Points to" && dns.ipv4 ? (
                      <button
                        type="button"
                        onClick={() => void onCopy("dns-ip", dns.ipv4)}
                        className="shrink-0 rounded-md border border-white/[0.08] px-2 py-0.5 text-[10px] font-semibold text-neutral-300 hover:bg-white/[0.06]"
                      >
                        {copied === "dns-ip" ? "Copied" : "Copy"}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <p className="mt-3 text-[10px] text-neutral-500">
            After DNS resolves, visit{" "}
            <span className="font-mono text-sky-300">http://{dns.domain}</span>
            {". "}
            For HTTPS:{" "}
            <span className="font-mono text-neutral-400">{dns.certbotCommand}</span>
          </p>

          {onVerifyDns ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void onVerifyDns()}
                disabled={dnsChecking}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-[11px] font-semibold text-neutral-200 hover:bg-white/[0.08] disabled:opacity-50"
              >
                {dnsChecking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : dnsResolved ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Globe className="h-3.5 w-3.5" />
                )}
                Verify DNS
              </button>
              {onCopy ? (
                <button
                  type="button"
                  onClick={() => void onCopy("certbot", dns.certbotCommand)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-[11px] font-semibold text-neutral-200 hover:bg-white/[0.08]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copied === "certbot" ? "Copied" : "Copy HTTPS command"}
                </button>
              ) : null}
            </div>
          ) : null}

          {dnsResult ? (
            <p
              className={[
                "mt-2 text-[11px]",
                dnsResolved ? "text-emerald-300" : "text-amber-200",
              ].join(" ")}
            >
              {dnsResult}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
