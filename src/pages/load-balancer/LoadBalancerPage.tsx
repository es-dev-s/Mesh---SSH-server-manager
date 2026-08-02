import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Database,
  Info,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { getPageMeta } from "../page-config";
import type {
  CreateLbInput,
  LbApplyResult,
  LbBackend,
  LbBackendLiveStats,
  LbDeleteResult,
  LbLiveStats,
  LbPool,
  LbPoolLiveStats,
  UpdateLbInput,
} from "../../types/load-balancer";
import { ALGORITHM_LABELS } from "../../types/load-balancer";
import {
  createLbRequest,
  deleteLbRequest,
  updateLbRequest,
  useLoadBalancerLiveStats,
  useLoadBalancerOverview,
} from "./useLoadBalancerOverview";

// ── Design tokens ──────────────────────────────────────────────────────────
const card =
  "overflow-hidden rounded-2xl border border-white/[0.08] bg-[#1c1c1e]/80 shadow-[0_8px_40px_rgba(0,0,0,0.35)] backdrop-blur-xl";
const field =
  "w-full rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 text-[13px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.18] focus:bg-[#0c0c0d]";
const label =
  "block text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500";

async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
}

// ── Nginx config preview ───────────────────────────────────────────────────
function buildNginxPreview(
  name: string,
  listenPort: string,
  algorithm: string,
  backends: LbBackend[],
  keepalive: string,
  websocketEnabled: boolean,
): string {
  const slug = slugify(name) || "my-app";
  const ident = slug.replace(/[^a-z0-9]/g, "_").replace(/^_+|_+$/g, "") || "my_app";
  const algLine =
    algorithm === "least_conn"
      ? "    least_conn;\n"
      : algorithm === "ip_hash"
        ? "    ip_hash;\n"
        : "";
  const serverLines = backends
    .filter((b) => b.host && b.port)
    .map(
      (b) =>
        `    server ${b.host}:${b.port} weight=${b.weight} max_fails=${b.maxFails} fail_timeout=${b.failTimeoutSecs}s${b.backup ? " backup" : ""};`,
    )
    .join("\n");
  const ka = Number(keepalive) || 64;
  const port = Number(listenPort) || 9000;
  const mapBlock = websocketEnabled
    ? `map $http_upgrade $mesh_lb_${ident}_upgrade {
    default upgrade;
    ''      "";
}

`
    : "";
  const connection = websocketEnabled
    ? `        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $mesh_lb_${ident}_upgrade;`
    : `        proxy_set_header Connection "";`;

  return `${mapBlock}upstream mesh_lb_${ident} {
${algLine}${serverLines}
    keepalive ${ka};
}

server {
    listen ${port};
    listen [::]:${port};
    client_max_body_size 50m;

    location = /__mesh_health {
        access_log off;
        return 200 'ok\\n';
    }

    location / {
        proxy_pass http://mesh_lb_${ident};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
${connection}
        proxy_next_upstream error timeout http_502 http_503 http_504;
        proxy_next_upstream_tries 3;
        proxy_connect_timeout 5s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }
}`;
}

function slugify(name: string) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

// ── Algorithm picker (segmented control) ──────────────────────────────────
const ALGORITHMS = [
  { value: "round_robin", label: "Round Robin", hint: "Equal distribution" },
  { value: "least_conn", label: "Least Conn", hint: "Fewest active connections" },
  { value: "ip_hash", label: "IP Hash", hint: "Sticky sessions" },
] as const;

function AlgorithmPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex gap-2">
      {ALGORITHMS.map((algo) => (
        <button
          key={algo.value}
          type="button"
          onClick={() => onChange(algo.value)}
          className={[
            "flex-1 rounded-xl border px-3 py-2.5 text-left transition-all",
            value === algo.value
              ? "border-white/[0.18] bg-white/[0.07] shadow-[0_0_0_1px_rgba(255,255,255,0.08)]"
              : "border-white/[0.05] bg-white/[0.02] hover:border-white/[0.1] hover:bg-white/[0.04]",
          ].join(" ")}
        >
          <p
            className={[
              "text-[12px] font-semibold transition",
              value === algo.value ? "text-white" : "text-neutral-400",
            ].join(" ")}
          >
            {algo.label}
          </p>
          <p className="mt-0.5 text-[10px] text-neutral-600">{algo.hint}</p>
        </button>
      ))}
    </div>
  );
}

// ── BackendRow ─────────────────────────────────────────────────────────────
function BackendRow({
  backend,
  index,
  onUpdate,
  onRemove,
  canRemove,
}: {
  backend: LbBackend;
  index: number;
  onUpdate: (i: number, b: LbBackend) => void;
  onRemove: (i: number) => void;
  canRemove: boolean;
}) {
  return (
    <div className="grid grid-cols-[1fr_80px_64px_auto_auto] items-center gap-2">
      <input
        className={field}
        placeholder="127.0.0.1"
        value={backend.host}
        onChange={(e) => onUpdate(index, { ...backend, host: e.target.value })}
      />
      <input
        className={field}
        placeholder="3000"
        type="number"
        min={1}
        max={65535}
        value={backend.port}
        onChange={(e) => onUpdate(index, { ...backend, port: Number(e.target.value) })}
      />
      <input
        className={field}
        placeholder="1"
        type="number"
        min={1}
        value={backend.weight}
        onChange={(e) => onUpdate(index, { ...backend, weight: Number(e.target.value) })}
      />
      <label className="flex cursor-pointer select-none items-center gap-1.5 text-[11px] text-neutral-500 transition hover:text-neutral-300">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 accent-blue-500"
          checked={backend.backup}
          onChange={(e) => onUpdate(index, { ...backend, backup: e.target.checked })}
        />
        backup
      </label>
      <button
        type="button"
        disabled={!canRemove}
        onClick={() => onRemove(index)}
        className="rounded-lg p-1.5 text-neutral-700 transition hover:bg-white/[0.05] hover:text-red-400 disabled:pointer-events-none disabled:opacity-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function emptyBackend(): LbBackend {
  return {
    host: "127.0.0.1",
    port: 3000,
    weight: 1,
    backup: false,
    maxFails: 2,
    failTimeoutSecs: 10,
  };
}

// ── CreateLbPanel ──────────────────────────────────────────────────────────
interface PanelForm {
  name: string;
  listenPort: string;
  algorithm: string;
  backends: LbBackend[];
  keepalive: string;
  websocketEnabled: boolean;
}

function defaultForm(pool?: LbPool): PanelForm {
  if (pool) {
    return {
      name: pool.name,
      listenPort: String(pool.listenPort),
      algorithm: pool.algorithm,
      backends: pool.backends.map((b) => ({ ...b })),
      keepalive: String(pool.keepalive),
      websocketEnabled: pool.websocketEnabled ?? true,
    };
  }
  return {
    name: "",
    listenPort: "9000",
    algorithm: "least_conn",
    backends: [
      emptyBackend(),
      { ...emptyBackend(), port: 3001 },
    ],
    keepalive: "64",
    websocketEnabled: true,
  };
}

function CreateLbPanel({
  editPool,
  passwordlessSudo,
  submitting,
  submitError,
  applyResult,
  onSubmit,
  onCancel,
}: {
  editPool?: LbPool;
  passwordlessSudo: boolean;
  submitting: boolean;
  submitError: string | null;
  applyResult: LbApplyResult | null;
  onSubmit: (f: PanelForm) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<PanelForm>(() => defaultForm(editPool));
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);

  const isEdit = Boolean(editPool);

  const setField = <K extends keyof PanelForm>(k: K, v: PanelForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const updateBackend = useCallback((i: number, b: LbBackend) => {
    setForm((f) => {
      const backends = [...f.backends];
      backends[i] = b;
      return { ...f, backends };
    });
  }, []);

  const removeBackend = useCallback((i: number) => {
    setForm((f) => ({ ...f, backends: f.backends.filter((_, idx) => idx !== i) }));
  }, []);

  const addBackend = () => setForm((f) => ({ ...f, backends: [...f.backends, emptyBackend()] }));

  const preview = useMemo(
    () =>
      buildNginxPreview(
        form.name || "my-app",
        form.listenPort,
        form.algorithm,
        form.backends,
        form.keepalive,
        form.websocketEnabled,
      ),
    [form],
  );

  const stepDone = {
    configure: Boolean(applyResult),
    apply: Boolean(applyResult?.applied),
  };

  return (
    <section className={card}>
      {/* Panel header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
        <div>
          <h3 className="text-[15px] font-semibold text-white">
            {isEdit ? `Edit · ${editPool!.name}` : "New load balancer pool"}
          </h3>
          <p className="mt-0.5 text-[12px] text-neutral-500">
            nginx upstream · /etc/nginx/conf.d/mesh-lb-*.conf
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Step badges */}
          <div
            className={[
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide",
              stepDone.configure
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-white/[0.1] bg-white/[0.04] text-neutral-400",
            ].join(" ")}
          >
            <span
              className={[
                "flex h-4 w-4 items-center justify-center rounded-full text-[9px]",
                stepDone.configure ? "bg-emerald-500/20 text-emerald-300" : "bg-white/[0.08]",
              ].join(" ")}
            >
              {stepDone.configure ? "✓" : "1"}
            </span>
            Configure
          </div>
          <div
            className={[
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide",
              stepDone.apply
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : stepDone.configure
                  ? "border-white/[0.18] bg-white/[0.07] text-white"
                  : "border-white/[0.06] bg-white/[0.02] text-neutral-600",
            ].join(" ")}
          >
            <span
              className={[
                "flex h-4 w-4 items-center justify-center rounded-full text-[9px]",
                stepDone.apply
                  ? "bg-emerald-500/20 text-emerald-300"
                  : stepDone.configure
                    ? "bg-white/15"
                    : "bg-white/[0.04]",
              ].join(" ")}
            >
              {stepDone.apply ? "✓" : "2"}
            </span>
            {passwordlessSudo ? "Applied" : "Run"}
          </div>
        </div>
      </div>

      {/* Main grid: form left, preview right */}
      <div className="grid grid-cols-[1fr_320px] divide-x divide-white/[0.05]">
        {/* ── Left: form ── */}
        <div className="flex flex-col gap-5 p-5">
          {/* Name + Listen port */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={label}>Pool name</label>
              <input
                className={["mt-1.5", field].join(" ")}
                placeholder="my-app-lb"
                value={form.name}
                disabled={isEdit}
                onChange={(e) => setField("name", e.target.value)}
              />
              {slugify(form.name) && (
                <p className="mt-1 font-mono text-[10px] text-neutral-600">
                  slug: {slugify(form.name)}
                </p>
              )}
            </div>
            <div>
              <label className={label}>Listen port</label>
              <input
                className={["mt-1.5", field].join(" ")}
                type="number"
                min={1024}
                max={65535}
                placeholder="9000"
                value={form.listenPort}
                onChange={(e) => setField("listenPort", e.target.value)}
              />
              <p className="mt-1 text-[10px] text-neutral-600">
                ≥ 1024 · clients connect here
              </p>
            </div>
          </div>

          {/* Algorithm */}
          <div>
            <label className={label}>Algorithm</label>
            <div className="mt-1.5">
              <AlgorithmPicker
                value={form.algorithm}
                onChange={(v) => setField("algorithm", v)}
              />
            </div>
          </div>

          {/* Backends */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className={label}>Backends</label>
              <span className="text-[10px] text-neutral-600">host · port · weight · backup</span>
            </div>
            <div className="flex flex-col gap-2">
              {form.backends.map((b, i) => (
                <BackendRow
                  key={i}
                  backend={b}
                  index={i}
                  onUpdate={updateBackend}
                  onRemove={removeBackend}
                  canRemove={form.backends.length > 1}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={addBackend}
              className="mt-2.5 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] font-medium text-neutral-500 transition hover:bg-white/[0.04] hover:text-neutral-200"
            >
              <Plus className="h-3.5 w-3.5" />
              Add backend
            </button>
          </div>

          {/* Advanced: keepalive + websocket */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={label}>Keepalive connections</label>
              <input
                className={["mt-1.5", field].join(" ")}
                type="number"
                min={16}
                max={512}
                value={form.keepalive}
                onChange={(e) => setField("keepalive", e.target.value)}
              />
              <p className="mt-1 text-[10px] text-neutral-600">
                64+ recommended for high traffic
              </p>
            </div>
            <div>
              <label className={label}>WebSockets</label>
              <label className="mt-1.5 flex cursor-pointer items-center gap-2 rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 text-[13px] text-neutral-200">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-violet-500"
                  checked={form.websocketEnabled}
                  onChange={(e) => setField("websocketEnabled", e.target.checked)}
                />
                Enable Upgrade headers
              </label>
              <p className="mt-1 text-[10px] text-neutral-600">
                Keep on for Socket.IO / realtime apps
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-emerald-500/15 bg-emerald-500/[0.04] px-3.5 py-3 text-[11px] leading-relaxed text-neutral-400">
            <p className="font-semibold text-emerald-200/90">Production-safe apply</p>
            <p className="mt-1">
              Mesh writes a staging file, runs <code className="font-mono text-neutral-300">nginx -t</code>, then
              reloads. On failure the previous config is restored — your live site should not stay broken.
            </p>
            <p className="mt-1.5 text-neutral-500">
              After create: point Proxy/frontend at listen port · health check{" "}
              <code className="font-mono">/__mesh_health</code>
            </p>
          </div>

          {/* Errors / results */}
          {submitError && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/20 bg-red-500/[0.08] px-4 py-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <p className="text-[13px] text-red-200">{submitError}</p>
            </div>
          )}

          {applyResult && !applyResult.applied && applyResult.applyCommand && (
            <div className="rounded-xl border border-amber-500/20 bg-amber-500/[0.08] px-4 py-3.5">
              <p className="mb-2 text-[12px] font-semibold text-amber-300">
                Staged — run this command in the Server terminal:
              </p>
              <code className="block break-all rounded-lg bg-black/30 px-3 py-2 font-mono text-[11px] leading-relaxed text-neutral-300">
                {applyResult.applyCommand}
              </code>
              <button
                type="button"
                onClick={async () => {
                  if (applyResult.applyCommand) {
                    await copyText(applyResult.applyCommand);
                    setCopiedCmd(true);
                    setTimeout(() => setCopiedCmd(false), 2000);
                  }
                }}
                className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-amber-400 transition hover:text-amber-200"
              >
                {copiedCmd ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCmd ? "Copied!" : "Copy command"}
              </button>
            </div>
          )}

          {applyResult?.applied && (
            <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.08] px-4 py-3">
              <Check className="h-4 w-4 shrink-0 text-emerald-400" />
              <p className="text-[13px] text-emerald-200">{applyResult.message}</p>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.05] pt-1">
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-2 text-[12px] font-semibold text-neutral-300 transition hover:bg-white/[0.06] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onSubmit(form)}
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2 text-[12px] font-semibold text-black transition hover:bg-neutral-200 disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {isEdit ? "Save changes" : "Create pool"}
            </button>
          </div>
        </div>

        {/* ── Right: nginx preview ── */}
        <div className="flex flex-col bg-[#0c0c0d]/50">
          <div className="flex items-center justify-between border-b border-white/[0.05] px-4 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-600">
              Config preview
            </p>
            <button
              type="button"
              onClick={async () => {
                await copyText(preview);
                setCopiedConfig(true);
                setTimeout(() => setCopiedConfig(false), 2000);
              }}
              className="flex items-center gap-1 text-[10px] font-medium text-neutral-600 transition hover:text-neutral-300"
            >
              {copiedConfig ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copiedConfig ? "Copied" : "Copy"}
            </button>
          </div>
          <pre className="flex-1 overflow-auto p-4 font-mono text-[10.5px] leading-relaxed text-neutral-500">
            <code>{preview}</code>
          </pre>
          <div className="border-t border-white/[0.04] px-4 py-3">
            <div className="flex items-start gap-2">
              <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-700" />
              <p className="text-[10px] leading-relaxed text-neutral-700">
                Writes to <span className="font-mono">conf.d/mesh-lb-*.conf</span> only.
                <br />
                <span className="font-mono">sites-available/app</span> is never touched.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── Pool row in the table ──────────────────────────────────────────────────
function PoolRow({
  pool,
  onEdit,
  onDelete,
}: {
  pool: LbPool;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <tr className="group border-b border-white/[0.03] transition hover:bg-white/[0.015]">
      {/* Name + port */}
      <td className="py-3.5 pr-3 pl-5">
        <p className="text-[13px] font-semibold text-white">{pool.name}</p>
        <p className="mt-0.5 font-mono text-[11px] text-neutral-500">
          conf.d/mesh-lb-{pool.slug}.conf
        </p>
      </td>

      {/* Listen port */}
      <td className="py-3.5 pr-3">
        <span className="rounded-lg border border-white/[0.07] bg-white/[0.04] px-2.5 py-1 font-mono text-[12px] text-neutral-200">
          :{pool.listenPort}
        </span>
      </td>

      {/* Algorithm */}
      <td className="py-3.5 pr-3 text-[12px] text-neutral-400">
        {ALGORITHM_LABELS[pool.algorithm] ?? pool.algorithm}
      </td>

      {/* Backends */}
      <td className="py-3.5 pr-3">
        <div className="flex flex-wrap gap-1">
          {pool.backends.map((b, i) => (
            <span
              key={i}
              className="rounded-md border border-white/[0.05] bg-white/[0.03] px-2 py-0.5 font-mono text-[10.5px] text-neutral-500"
            >
              {b.host}:{b.port}
              {b.weight > 1 ? ` w=${b.weight}` : ""}
              {b.backup ? " ↩" : ""}
            </span>
          ))}
        </div>
      </td>

      {/* Status */}
      <td className="py-3.5 pr-3">
        <div className="flex items-center gap-1.5">
          <span
            className={[
              "h-1.5 w-1.5 rounded-full",
              pool.portActive ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.6)]" : "bg-neutral-700",
            ].join(" ")}
          />
          <span
            className={[
              "text-[11px] font-semibold",
              pool.portActive ? "text-emerald-400" : "text-neutral-600",
            ].join(" ")}
          >
            {pool.portActive ? "active" : "idle"}
          </span>
        </div>
      </td>

      {/* Actions */}
      <td className="py-3.5 pr-5 text-right">
        <div className="flex items-center justify-end gap-1 opacity-0 transition group-hover:opacity-100">
          <button
            type="button"
            onClick={onEdit}
            className="rounded-lg px-2.5 py-1 text-[11px] font-semibold text-neutral-400 transition hover:bg-white/[0.05] hover:text-white"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={onDelete}
            className="rounded-lg p-1.5 text-neutral-700 transition hover:bg-red-500/10 hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
}

// ── Delete sheet ───────────────────────────────────────────────────────────
function DeleteSheet({
  pool,
  onConfirm,
  onCancel,
  deleting,
  error,
  result,
}: {
  pool: LbPool;
  onConfirm: () => void;
  onCancel: () => void;
  deleting: boolean;
  error: string | null;
  result: LbDeleteResult | null;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <section className={[card, "border-red-500/10"].join(" ")}>
      <div className="border-b border-white/[0.06] px-5 py-4">
        <h3 className="text-[15px] font-semibold text-white">Delete pool</h3>
        <p className="mt-0.5 text-[12px] text-neutral-500">
          This removes the nginx config file and reloads nginx.
        </p>
      </div>

      <div className="p-5">
        <div className="flex items-start gap-3 rounded-xl border border-white/[0.05] bg-white/[0.02] px-4 py-3.5">
          <Network className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
          <div>
            <p className="text-[13px] font-semibold text-white">{pool.name}</p>
            <p className="mt-0.5 text-[11px] text-neutral-500">
              Port {pool.listenPort} · {pool.backends.length} backend
              {pool.backends.length !== 1 ? "s" : ""} ·{" "}
              {ALGORITHM_LABELS[pool.algorithm] ?? pool.algorithm}
            </p>
          </div>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/[0.08] px-4 py-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <p className="text-[13px] text-red-200">{error}</p>
          </div>
        )}

        {result && !result.deleted && result.applyCommand && (
          <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.08] px-4 py-3.5">
            <p className="mb-2 text-[12px] font-semibold text-amber-300">
              Run in Server terminal:
            </p>
            <code className="block break-all rounded-lg bg-black/30 px-3 py-2 font-mono text-[11px] text-neutral-300">
              {result.applyCommand}
            </code>
            <button
              type="button"
              onClick={async () => {
                if (result.applyCommand) {
                  await copyText(result.applyCommand);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }
              }}
              className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-400 hover:text-amber-200"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy command"}
            </button>
          </div>
        )}

        <div className="mt-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-2 text-[12px] font-semibold text-neutral-300 transition hover:bg-white/[0.06] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-[12px] font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
          >
            {deleting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            Delete pool
          </button>
        </div>
      </div>
    </section>
  );
}

// ── TCP stub ───────────────────────────────────────────────────────────────
function TcpStubSection() {
  return (
    <section className="overflow-hidden rounded-2xl border border-white/[0.05] bg-[#1c1c1e]/40">
      <div className="flex items-center gap-3 border-b border-white/[0.04] px-5 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/[0.04]">
          <Database className="h-4 w-4 text-neutral-600" />
        </div>
        <div>
          <p className="text-[13px] font-semibold text-neutral-500">
            TCP Load Balancer — Postgres / Redis
          </p>
          <p className="text-[11px] text-neutral-700">Layer 4 stream balancing · Phase 2</p>
        </div>
        <span className="ml-auto rounded-full border border-white/[0.05] bg-white/[0.02] px-2.5 py-0.5 text-[10px] font-semibold text-neutral-700">
          Coming soon
        </span>
      </div>
      <div className="grid grid-cols-2 divide-x divide-white/[0.04] px-0">
        {[
          {
            icon: Database,
            name: "PostgreSQL",
            desc: "nginx stream module with HA failover between replicas",
          },
          {
            icon: Zap,
            name: "Redis",
            desc: "Read replica routing and sentinel-aware failover",
          },
        ].map(({ icon: Icon, name, desc }) => (
          <div key={name} className="flex items-start gap-3 px-5 py-4 opacity-40">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
            <div>
              <p className="text-[12px] font-semibold text-neutral-400">{name} balancing</p>
              <p className="mt-0.5 text-[11px] text-neutral-600">{desc}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ── Live connection monitor ────────────────────────────────────────────────
function LiveConnectionMonitor({
  stats,
  error,
}: {
  stats: LbLiveStats | null;
  error: string | null;
}) {
  if (error) {
    return (
      <section className={card}>
        <div className="flex items-start gap-2.5 px-5 py-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p className="text-[13px] text-amber-200">{error}</p>
        </div>
      </section>
    );
  }

  if (!stats) {
    return (
      <section className={card}>
        <div className="flex items-center gap-2 px-5 py-6 text-neutral-600">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span className="text-[13px]">Reading live traffic…</span>
        </div>
      </section>
    );
  }

  if (stats.pools.length === 0) return null;

  const listenHint = stats.pools[0]?.listenPort ?? 9000;

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
          </span>
          <div>
            <p className="text-[13px] font-semibold text-white">Live traffic</p>
            <p className="text-[11px] text-neutral-500">
              HTTP hits (60s) + open sockets · ping does not count — use browser/curl to :{listenHint}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4 text-[12px]">
          <div>
            <span className="text-neutral-500">Hits/min </span>
            <span className="font-semibold tabular-nums text-emerald-300">
              {stats.totalRequestsLastMinute}
            </span>
          </div>
          <div>
            <span className="text-neutral-500">Open clients </span>
            <span className="font-semibold tabular-nums text-white">
              {stats.totalClientConnections}
            </span>
          </div>
          <div>
            <span className="text-neutral-500">Upstream sockets </span>
            <span className="font-semibold tabular-nums text-white">
              {stats.totalBackendConnections}
            </span>
          </div>
        </div>
      </div>

      {!stats.pools.some((p) => p.accessLogEnabled) ? (
        <div className="border-b border-amber-500/15 bg-amber-500/[0.06] px-5 py-3 text-[12px] text-amber-100">
          Hit counters need the new access log. Open this pool → Save changes once, then send HTTP
          traffic to the listen port (not ICMP ping).
        </div>
      ) : null}

      <div className="divide-y divide-white/[0.04]">
        {stats.pools.map((pool) => (
          <LivePoolRow key={pool.slug} pool={pool} />
        ))}
      </div>
    </section>
  );
}

function LivePoolRow({ pool }: { pool: LbPoolLiveStats }) {
  const max = Math.max(
    1,
    ...pool.backends.map((b) => Math.max(b.activeConnections, b.requestsLastMinute)),
  );

  return (
    <div className="px-5 py-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[13px] font-semibold text-neutral-100">{pool.name}</p>
          <p className="font-mono text-[11px] text-neutral-500">listen :{pool.listenPort}</p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-neutral-400">
          <span>
            Hits{" "}
            <span className="tabular-nums font-semibold text-emerald-300">
              {pool.requestsLastMinute}
            </span>
          </span>
          <span>
            Clients{" "}
            <span className="tabular-nums font-semibold text-white">{pool.clientConnections}</span>
          </span>
          <span>
            Upstream{" "}
            <span className="tabular-nums font-semibold text-white">{pool.backendConnections}</span>
          </span>
        </div>
      </div>

      <div className="space-y-2">
        {pool.backends.map((backend) => (
          <LiveBackendBar key={`${backend.host}:${backend.port}`} backend={backend} max={max} />
        ))}
      </div>
    </div>
  );
}

function LiveBackendBar({
  backend,
  max,
}: {
  backend: LbBackendLiveStats;
  max: number;
}) {
  const score = Math.max(backend.activeConnections, backend.requestsLastMinute);
  const pct = Math.round((score / max) * 100);

  return (
    <div className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={[
              "h-1.5 w-1.5 shrink-0 rounded-full",
              backend.listening ? "bg-emerald-400" : "bg-neutral-600",
            ].join(" ")}
          />
          <span className="truncate font-mono text-[12px] text-neutral-200">
            {backend.host}:{backend.port}
          </span>
          {backend.backup ? (
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-neutral-500">
              backup
            </span>
          ) : null}
          {!backend.listening ? (
            <span className="text-[10px] text-amber-400/90">not listening</span>
          ) : null}
        </div>
        <span className="shrink-0 text-[12px] text-neutral-300">
          <span className="font-semibold tabular-nums text-emerald-300">
            {backend.requestsLastMinute}
          </span>
          <span className="text-neutral-500"> hits</span>
          <span className="mx-1.5 text-neutral-700">·</span>
          <span className="font-semibold tabular-nums text-white">{backend.activeConnections}</span>
          <span className="text-neutral-500"> conn</span>
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className="h-full rounded-full bg-violet-500/80 transition-all duration-500"
          style={{ width: `${score === 0 ? 0 : Math.max(6, pct)}%` }}
        />
      </div>
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────
type ViewMode =
  | { type: "list" }
  | { type: "create" }
  | { type: "edit"; pool: LbPool }
  | { type: "delete"; pool: LbPool };

export function LoadBalancerPage() {
  const meta = getPageMeta("loadbalancer");
  const { overview, loading, error, refresh, isConnected } = useLoadBalancerOverview();
  const liveEnabled = isConnected && Boolean(overview && overview.pools.length > 0);
  const { stats: liveStats, error: liveError } = useLoadBalancerLiveStats(liveEnabled);

  const [view, setView] = useState<ViewMode>({ type: "list" });
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<LbApplyResult | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteResult, setDeleteResult] = useState<LbDeleteResult | null>(null);

  const goList = useCallback(() => {
    setView({ type: "list" });
    setSubmitError(null);
    setApplyResult(null);
    setDeleteError(null);
    setDeleteResult(null);
  }, []);

  const handleSubmit = async (form: PanelForm) => {
    setSubmitting(true);
    setSubmitError(null);
    setApplyResult(null);
    try {
      let result: LbApplyResult;
      if (view.type === "create") {
        const input: CreateLbInput = {
          name: form.name.trim(),
          listenPort: Number(form.listenPort),
          algorithm: form.algorithm,
          backends: form.backends,
          keepalive: Number(form.keepalive),
          websocketEnabled: form.websocketEnabled,
        };
        result = await createLbRequest(input);
      } else if (view.type === "edit") {
        const input: UpdateLbInput = {
          slug: view.pool.slug,
          listenPort: Number(form.listenPort),
          algorithm: form.algorithm,
          backends: form.backends,
          keepalive: Number(form.keepalive),
          websocketEnabled: form.websocketEnabled,
        };
        result = await updateLbRequest(input);
      } else {
        return;
      }
      setApplyResult(result);
      await refresh();
      if (result.applied) {
        setTimeout(goList, 1200);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (view.type !== "delete") return;
    setDeleting(true);
    setDeleteError(null);
    setDeleteResult(null);
    try {
      const result = await deleteLbRequest(view.pool.slug);
      setDeleteResult(result);
      await refresh();
      if (result.deleted) {
        setTimeout(goList, 1000);
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const isBusy = view.type !== "list";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Header */}
      <div className="shrink-0 border-b border-white/[0.05] px-6 py-5">
        <PageHeader
          title={meta.title}
          subtitle="Production HTTP upstream pools · failover · WebSocket · nginx conf.d isolation"
          connectionState={isBusy ? undefined : undefined}
          actions={
            <div className="flex items-center gap-2">
              {isConnected && view.type === "list" && (
                <button
                  type="button"
                  onClick={() => {
                    setApplyResult(null);
                    setSubmitError(null);
                    setView({ type: "create" });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-[12px] font-semibold text-black transition hover:bg-neutral-200"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New pool
                </button>
              )}
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading || !isConnected}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3.5 py-2 text-[12px] font-semibold text-neutral-200 transition hover:bg-white/[0.08] disabled:opacity-40"
              >
                {loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Refresh
              </button>
            </div>
          }
        />
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-5xl space-y-4">

          {/* Not connected */}
          {!isConnected && (
            <div className="rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.015] px-6 py-10 text-center">
              <Server className="mx-auto mb-3 h-8 w-8 text-neutral-700" />
              <p className="text-[14px] font-semibold text-neutral-400">No server connected</p>
              <p className="mt-1 text-[13px] text-neutral-600">
                Connect to a server to manage load balancer pools.
              </p>
            </div>
          )}

          {/* Top-level error */}
          {error && isConnected && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/20 bg-red-500/[0.08] px-4 py-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <p className="text-[13px] text-red-200">{error}</p>
            </div>
          )}

          {/* conf.d warning */}
          {isConnected && overview && !overview.confdAvailable && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/20 bg-amber-500/[0.08] px-4 py-3">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <p className="text-[13px] text-amber-200">
                <code className="font-mono">/etc/nginx/conf.d</code> include not detected in
                nginx.conf. Ensure your server's nginx.conf contains{" "}
                <code className="font-mono">include /etc/nginx/conf.d/*.conf;</code> before
                creating pools.
              </p>
            </div>
          )}

          {/* Create / Edit panel */}
          {isConnected && (view.type === "create" || view.type === "edit") && (
            <CreateLbPanel
              editPool={view.type === "edit" ? view.pool : undefined}
              passwordlessSudo={overview?.passwordlessSudo ?? true}
              submitting={submitting}
              submitError={submitError}
              applyResult={applyResult}
              onSubmit={handleSubmit}
              onCancel={goList}
            />
          )}

          {/* Delete confirm */}
          {isConnected && view.type === "delete" && (
            <DeleteSheet
              pool={view.pool}
              onConfirm={handleDelete}
              onCancel={goList}
              deleting={deleting}
              error={deleteError}
              result={deleteResult}
            />
          )}

          {/* Live connection monitor */}
          {isConnected && view.type === "list" && overview && overview.pools.length > 0 && (
            <LiveConnectionMonitor stats={liveStats} error={liveError} />
          )}

          {/* Pool list */}
          {isConnected && view.type === "list" && (
            <section className={card}>
              <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
                <p className="text-[13px] font-semibold text-[#f8f9fa]">
                  Active pools{overview ? ` (${overview.pools.length})` : ""}
                </p>
                {overview?.serverHost && (
                  <p className="font-mono text-[11px] text-neutral-600">{overview.serverHost}</p>
                )}
              </div>

              {loading && !overview ? (
                <div className="flex items-center gap-2 px-5 py-8 text-neutral-600">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span className="text-[13px]">Loading…</span>
                </div>
              ) : overview && overview.pools.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
                  <Activity className="h-8 w-8 text-neutral-800" />
                  <div>
                    <p className="text-[14px] font-semibold text-neutral-400">No pools yet</p>
                    <p className="mt-1 text-[13px] text-neutral-600">
                      Create a pool to distribute traffic across your PM2 apps.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setApplyResult(null);
                      setSubmitError(null);
                      setView({ type: "create" });
                    }}
                    className="mt-1 inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-4 py-2 text-[12px] font-semibold text-neutral-200 transition hover:bg-white/[0.08]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Create first pool
                  </button>
                </div>
              ) : overview && overview.pools.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-white/[0.04] text-[9px] font-semibold uppercase tracking-wider text-neutral-600">
                        <th className="px-5 pb-2.5 pt-3">Name</th>
                        <th className="pr-3 pb-2.5 pt-3">Port</th>
                        <th className="pr-3 pb-2.5 pt-3">Algorithm</th>
                        <th className="pr-3 pb-2.5 pt-3">Backends</th>
                        <th className="pr-3 pb-2.5 pt-3">Status</th>
                        <th className="pr-5 pb-2.5 pt-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.pools.map((pool) => (
                        <PoolRow
                          key={pool.slug}
                          pool={pool}
                          onEdit={() => {
                            setApplyResult(null);
                            setSubmitError(null);
                            setView({ type: "edit", pool });
                          }}
                          onDelete={() => {
                            setDeleteError(null);
                            setDeleteResult(null);
                            setView({ type: "delete", pool });
                          }}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>
          )}

          {/* Isolation info row */}
          {isConnected && overview && view.type === "list" && (
            <div className="flex items-center gap-3 rounded-2xl border border-white/[0.04] bg-white/[0.01] px-5 py-3.5">
              <Shield className="h-4 w-4 shrink-0 text-neutral-700" />
              <p className="text-[12px] leading-relaxed text-neutral-700">
                LB configs live in{" "}
                <code className="font-mono text-neutral-600">/etc/nginx/conf.d/mesh-lb-*.conf</code>
                {" "}and are invisible to the Proxy page.{" "}
                <code className="font-mono text-neutral-600">sites-available/app</code> is never
                modified.
              </p>
            </div>
          )}

          {/* TCP stub */}
          {isConnected && <TcpStubSection />}
        </div>
      </div>
    </div>
  );
}
