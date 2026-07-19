import { invoke } from "@tauri-apps/api/core";
import { Check, Loader2, Plus, Server, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { FullConfigServerButton } from "../../components/server/FullConfigServerModal";
import { PageHeader } from "../../components/ui/PageHeader";
import {
  ModulePrimaryButton,
  ModuleRowButton,
  ModuleSecondaryButton,
  PageModule,
} from "../../components/ui/PageModule";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  SaveSshProfileInput,
  SshProfileListItem,
  SshProfileRecord,
} from "../../types/ssh-profile";
import { getPageMeta } from "../page-config";

const fieldClassName =
  "mt-1.5 w-full rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 text-[13px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.18]";
const labelClassName =
  "text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500";

const emptyForm = {
  name: "",
  user: "",
  host: "",
  port: "22",
  password: "",
  keyPath: "",
  keyPassphrase: "",
  dnsIp: "",
};

export function SettingsPage() {
  const meta = getPageMeta("settings");
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";

  const [profiles, setProfiles] = useState<SshProfileListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [setActiveOnSave, setSetActiveOnSave] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const activeProfile = profiles.find((profile) => profile.isActive);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProfiles(await invoke<SshProfileListItem[]>("list_ssh_profiles"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function startCreate() {
    setEditingId("new");
    setForm(emptyForm);
    setSetActiveOnSave(profiles.length === 0);
    setShowEditor(true);
  }

  async function startEdit(id: string) {
    setError(null);
    try {
      const profile = await invoke<SshProfileRecord>("get_ssh_profile", { id });
      setEditingId(id);
      setForm({
        name: profile.name,
        user: profile.user,
        host: profile.host,
        port: String(profile.port),
        password: "",
        keyPath: profile.keyPath ?? "",
        keyPassphrase: "",
        dnsIp: profile.dnsIp ?? "",
      });
      setSetActiveOnSave(false);
      setShowEditor(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const port = Number.parseInt(form.port, 10);
      if (!Number.isFinite(port) || port <= 0) throw new Error("Port must be a positive number.");

      const payload: SaveSshProfileInput = {
        id: editingId === "new" ? null : editingId,
        name: form.name.trim(),
        user: form.user.trim(),
        host: form.host.trim(),
        port,
        password: form.password.trim() ? form.password : null,
        keyPath: form.keyPath.trim() ? form.keyPath.trim() : null,
        keyPassphrase: form.keyPassphrase.trim() ? form.keyPassphrase : null,
        dnsIp: form.dnsIp.trim() ? form.dnsIp.trim() : null,
        setActive: setActiveOnSave || editingId === "new",
      };

      await invoke<SshProfileRecord>("save_ssh_profile", { input: payload });
      setEditingId(null);
      setShowEditor(false);
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleActivate(id: string) {
    setActivatingId(id);
    setError(null);
    try {
      await invoke("set_active_ssh_profile", { profileId: id });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActivatingId(null);
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      await invoke("delete_ssh_profile", { id });
      if (editingId === id) {
        setEditingId(null);
        setShowEditor(false);
        setForm(emptyForm);
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 py-6">
      <PageHeader
        title={meta.title}
        subtitle={meta.description}
        connectionState={snapshot.state}
      />

      <div className="mx-auto mt-6 w-full max-w-3xl space-y-4">
        {error ? (
          <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-[12px] text-red-300">
            {error}
          </p>
        ) : null}

        <PageModule
          title="Active connection"
          subtitle="Credentials used for Deploy, Server, and Proxy"
          icon={Server}
        >
          {activeProfile ? (
            <p className="font-mono text-[13px] text-neutral-300">
              {activeProfile.user}@{activeProfile.host}:{activeProfile.port}
              <span className="ml-2 text-neutral-500">· {activeProfile.name}</span>
            </p>
          ) : (
            <p className="text-[13px] text-neutral-500">No active profile — add one below.</p>
          )}
        </PageModule>

        <div className="space-y-2">
          <ModuleRowButton
            title="SSH profiles"
            subtitle={
              loading
                ? "Loading…"
                : `${profiles.length} saved profile${profiles.length === 1 ? "" : "s"}`
            }
            icon={Users}
            badge={profiles.length > 0 ? String(profiles.length) : undefined}
            onClick={() => setShowEditor((open) => !open)}
            trailing={
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  startCreate();
                }}
                className="rounded-lg border border-white/[0.08] p-2 text-neutral-300 hover:bg-white/[0.06]"
                aria-label="Add profile"
              >
                <Plus className="h-4 w-4" />
              </button>
            }
          />
          <FullConfigServerButton isConnected={isConnected} />
        </div>

        {(showEditor || profiles.length > 0) && (
          <PageModule
            title={editingId ? (editingId === "new" ? "New profile" : "Edit profile") : "Profiles"}
            subtitle="Stored locally in mesh.db until you delete them"
            icon={Users}
            action={
              !editingId ? (
                <ModulePrimaryButton onClick={startCreate} icon={Plus}>
                  Add
                </ModulePrimaryButton>
              ) : null
            }
          >
            {editingId ? (
              <form onSubmit={(event) => void handleSave(event)} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block sm:col-span-2">
                    <span className={labelClassName}>Display name</span>
                    <input
                      className={fieldClassName}
                      value={form.name}
                      onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                      required
                    />
                  </label>
                  <label className="block">
                    <span className={labelClassName}>Host</span>
                    <input
                      className={fieldClassName}
                      value={form.host}
                      onChange={(event) => setForm((prev) => ({ ...prev, host: event.target.value }))}
                      required
                    />
                  </label>
                  <label className="block">
                    <span className={labelClassName}>Port</span>
                    <input
                      className={fieldClassName}
                      value={form.port}
                      onChange={(event) => setForm((prev) => ({ ...prev, port: event.target.value }))}
                      required
                    />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className={labelClassName}>User</span>
                    <input
                      className={fieldClassName}
                      value={form.user}
                      onChange={(event) => setForm((prev) => ({ ...prev, user: event.target.value }))}
                      required
                    />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className={labelClassName}>Password</span>
                    <input
                      type="password"
                      className={fieldClassName}
                      value={form.password}
                      onChange={(event) => setForm((prev) => ({ ...prev, password: event.target.value }))}
                      placeholder={editingId !== "new" ? "Leave blank to keep saved" : undefined}
                      autoComplete="off"
                    />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className={labelClassName}>SSH key path</span>
                    <input
                      className={fieldClassName}
                      value={form.keyPath}
                      onChange={(event) => setForm((prev) => ({ ...prev, keyPath: event.target.value }))}
                    />
                  </label>
                  <label className="block sm:col-span-2">
                    <span className={labelClassName}>DNS IP (optional)</span>
                    <input
                      className={fieldClassName}
                      value={form.dnsIp}
                      onChange={(event) => setForm((prev) => ({ ...prev, dnsIp: event.target.value }))}
                    />
                  </label>
                </div>
                <label className="flex items-center gap-2 text-[12px] text-neutral-400">
                  <input
                    type="checkbox"
                    checked={setActiveOnSave}
                    onChange={(event) => setSetActiveOnSave(event.target.checked)}
                  />
                  Set active and connect after saving
                </label>
                <div className="flex justify-end gap-2">
                  <ModuleSecondaryButton
                    onClick={() => {
                      setEditingId(null);
                      setForm(emptyForm);
                    }}
                  >
                    Cancel
                  </ModuleSecondaryButton>
                  <ModulePrimaryButton type="submit" loading={saving}>
                    Save profile
                  </ModulePrimaryButton>
                </div>
              </form>
            ) : (
              <div className="space-y-2">
                {profiles.map((profile) => (
                  <div
                    key={profile.id}
                    className={[
                      "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3",
                      profile.isActive
                        ? "border-emerald-500/20 bg-emerald-500/[0.05]"
                        : "border-white/[0.05] bg-white/[0.02]",
                    ].join(" ")}
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-white">{profile.name}</p>
                      <p className="mt-0.5 font-mono text-[11px] text-neutral-500">
                        {profile.user}@{profile.host}:{profile.port}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {!profile.isActive ? (
                        <ModuleSecondaryButton
                          loading={activatingId === profile.id}
                          onClick={() => void handleActivate(profile.id)}
                        >
                          <Check className="mr-1 inline h-3.5 w-3.5" />
                          Use
                        </ModuleSecondaryButton>
                      ) : null}
                      <ModuleSecondaryButton onClick={() => void startEdit(profile.id)}>
                        Edit
                      </ModuleSecondaryButton>
                      <button
                        type="button"
                        onClick={() => void handleDelete(profile.id)}
                        disabled={deletingId === profile.id}
                        className="inline-flex items-center rounded-xl border border-red-500/20 px-3 py-2 text-[12px] font-semibold text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        {deletingId === profile.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </PageModule>
        )}
      </div>
    </div>
  );
}
