import type { ConnectionState } from "../../types/ssh";

const dotStyles: Record<ConnectionState, string> = {
  connected:
    "bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.65)]",
  connecting:
    "bg-white/90 animate-pulse shadow-[0_0_8px_rgba(255,255,255,0.35)]",
  reconnecting:
    "bg-amber-400 animate-pulse shadow-[0_0_8px_rgba(251,191,36,0.45)]",
  disconnected: "bg-neutral-500 shadow-[0_0_4px_rgba(115,115,115,0.25)]",
  misconfigured: "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.45)]",
};

const labels: Record<ConnectionState, string> = {
  connected: "Connected",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  disconnected: "Offline",
  misconfigured: "Setup required",
};

export function ConnectionStatusBadge({ state }: { state: ConnectionState }) {
  return (
    <span
      role="status"
      aria-label={labels[state]}
      title={labels[state]}
      className={[
        "inline-block h-2.5 w-2.5 shrink-0 rounded-full transition-all duration-300",
        dotStyles[state],
      ].join(" ")}
    />
  );
}
