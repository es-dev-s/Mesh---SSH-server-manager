import { ClipboardPaste, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Modal } from "../../components/ui/Modal";

export type EnvVarRow = { id: string; key: string; value: string };

function parseEnvLine(line: string): { key: string; value: string } | null {
  let trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  if (trimmed.startsWith("export ")) {
    trimmed = trimmed.slice(7).trim();
  }

  const eqIndex = trimmed.indexOf("=");
  if (eqIndex === -1) {
    const key = trimmed.trim();
    return key ? { key, value: "" } : null;
  }

  const key = trimmed.slice(0, eqIndex).trim();
  if (!key) return null;

  let value = trimmed.slice(eqIndex + 1);
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  } else {
    value = value.replace(/\s+#.*$/, "").trim();
  }

  return { key, value };
}

export function parseEnvContent(content: string): EnvVarRow[] {
  const rows: EnvVarRow[] = [];
  const seen = new Set<string>();

  for (const line of content.replace(/\r\n/g, "\n").split("\n")) {
    const parsed = parseEnvLine(line);
    if (!parsed) continue;
    if (seen.has(parsed.key)) continue;
    seen.add(parsed.key);
    rows.push({ id: crypto.randomUUID(), key: parsed.key, value: parsed.value });
  }

  return rows;
}

export function mergeEnvRows(
  existing: EnvVarRow[],
  incoming: EnvVarRow[],
  mode: "replace" | "merge",
): EnvVarRow[] {
  if (mode === "replace") {
    return incoming.length ? incoming : existing;
  }

  const result = [...existing];
  const indexByKey = new Map<string, number>();

  for (let index = 0; index < result.length; index += 1) {
    const key = result[index].key.trim();
    if (key) indexByKey.set(key, index);
  }

  for (const row of incoming) {
    const key = row.key.trim();
    if (!key) continue;
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      result[existingIndex] = { ...result[existingIndex], value: row.value };
    } else {
      indexByKey.set(key, result.length);
      result.push(row);
    }
  }

  return result;
}

export function serializeEnvRows(rows: EnvVarRow[]): string {
  return rows
    .filter((row) => row.key.trim())
    .map((row) => `${row.key.trim()}=${row.value}`)
    .join("\n");
}

function EnvPasteModal({
  open,
  onClose,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  onApply: (rows: EnvVarRow[], mode: "replace" | "merge") => void;
}) {
  const [raw, setRaw] = useState("");
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(() => parseEnvContent(raw), [raw]);

  function handleApply() {
    if (!parsed.length) {
      setError("No valid KEY=VALUE lines found. Paste your .env file contents above.");
      return;
    }
    onApply(parsed, mode);
    setRaw("");
    setError(null);
    onClose();
  }

  function handleClose() {
    setError(null);
    onClose();
  }

  return (
    <Modal
      open={open}
      title="Paste environment variables"
      description="Paste your project's .env file or any KEY=VALUE block. Comments and export prefixes are supported."
      onClose={handleClose}
      widthClassName="max-w-2xl"
    >
      <div className="space-y-4 pb-1">
        <textarea
          autoFocus
          value={raw}
          onChange={(event) => {
            setRaw(event.target.value);
            if (error) setError(null);
          }}
          placeholder={
            "DATABASE_URL=postgresql://user:pass@localhost:5432/mydb\nJWT_SECRET=change-me\nPORT=8080\n# comments are ignored"
          }
          rows={10}
          spellCheck={false}
          className="w-full resize-y rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-white outline-none placeholder:text-neutral-600 focus:border-white/[0.18]"
        />

        {parsed.length > 0 ? (
          <p className="text-[11px] text-emerald-300">
            Parsed {parsed.length} variable{parsed.length === 1 ? "" : "s"}:{" "}
            {parsed
              .slice(0, 6)
              .map((row) => row.key)
              .join(", ")}
            {parsed.length > 6 ? ` +${parsed.length - 6} more` : ""}
          </p>
        ) : raw.trim() ? (
          <p className="text-[11px] text-neutral-500">
            Use one variable per line: <span className="font-mono">KEY=value</span>
          </p>
        ) : null}

        {error ? (
          <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
            Apply mode
          </span>
          <button
            type="button"
            onClick={() => setMode("merge")}
            className={[
              "rounded-lg px-3 py-1.5 text-[11px] font-semibold transition-colors",
              mode === "merge"
                ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-500/30"
                : "border border-white/[0.08] text-neutral-400 hover:bg-white/[0.04]",
            ].join(" ")}
          >
            Merge with existing
          </button>
          <button
            type="button"
            onClick={() => setMode("replace")}
            className={[
              "rounded-lg px-3 py-1.5 text-[11px] font-semibold transition-colors",
              mode === "replace"
                ? "bg-violet-500/20 text-violet-200 ring-1 ring-violet-500/30"
                : "border border-white/[0.08] text-neutral-400 hover:bg-white/[0.04]",
            ].join(" ")}
          >
            Replace all
          </button>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-xl border border-white/[0.08] px-4 py-2 text-[12px] font-semibold text-neutral-300 hover:bg-white/[0.04]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="rounded-xl bg-violet-600 px-4 py-2 text-[12px] font-semibold text-white hover:bg-violet-500"
          >
            Apply variables
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function EnvVarEditor({
  rows,
  onChange,
}: {
  rows: EnvVarRow[];
  onChange: (rows: EnvVarRow[]) => void;
}) {
  const [pasteOpen, setPasteOpen] = useState(false);

  function updateRow(id: string, patch: Partial<EnvVarRow>) {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function addRow() {
    onChange([...rows, { id: crypto.randomUUID(), key: "", value: "" }]);
  }

  function removeRow(id: string) {
    onChange(rows.filter((row) => row.id !== id));
  }

  function handlePasteApply(incoming: EnvVarRow[], mode: "replace" | "merge") {
    onChange(mergeEnvRows(rows, incoming, mode));
  }

  return (
    <div className="space-y-2">
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-white/[0.08] px-4 py-6 text-center text-[12px] text-neutral-500">
          No environment variables yet. Paste your project .env or add variables one by one.
        </p>
      ) : (
        rows.map((row) => (
          <div key={row.id} className="grid grid-cols-[1fr_1.2fr_auto] gap-2">
            <input
              value={row.key}
              onChange={(e) => updateRow(row.id, { key: e.target.value })}
              placeholder="KEY"
              className="rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3 py-2 font-mono text-[12px] text-white outline-none focus:border-white/[0.16]"
            />
            <input
              value={row.value}
              onChange={(e) => updateRow(row.id, { value: e.target.value })}
              placeholder="value"
              className="rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3 py-2 font-mono text-[12px] text-white outline-none focus:border-white/[0.16]"
            />
            <button
              type="button"
              onClick={() => removeRow(row.id)}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] text-neutral-400 hover:bg-red-500/10 hover:text-red-300"
              aria-label="Remove variable"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setPasteOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/25 bg-violet-500/10 px-3 py-2 text-[12px] font-semibold text-violet-200 hover:bg-violet-500/20"
        >
          <ClipboardPaste className="h-3.5 w-3.5" />
          Paste .env
        </button>
        <button
          type="button"
          onClick={addRow}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-[12px] font-semibold text-neutral-200 hover:bg-white/[0.08]"
        >
          <Plus className="h-3.5 w-3.5" />
          Add variable
        </button>
      </div>

      <EnvPasteModal
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        onApply={handlePasteApply}
      />
    </div>
  );
}
