import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import "./index.css";

function hideBootSplash() {
  const splash = document.getElementById("boot-splash");
  if (!splash) return;
  splash.classList.add("hidden");
  window.setTimeout(() => splash.remove(), 260);
}

async function revealApp() {
  try {
    await invoke("mark_app_ready");
  } catch {
    // Web dev outside Tauri.
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(hideBootSplash);
  });
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
void revealApp();
