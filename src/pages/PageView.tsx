import { useNavigationStore } from "../stores/useNavigationStore";
import { HomePage } from "./dashboard/HomePage";
import { ProxyPage } from "./proxy/ProxyPage";
import { ProjectsPage } from "./projects/ProjectsPage";
import { SettingsPage } from "./settings/SettingsPage";
import { BackupMigrationsPage } from "./backup/BackupMigrationsPage";
import { ServerPage } from "./server/ServerPage";
import { normalizePageId } from "./page-config";

export function PageView() {
  const activePageId = useNavigationStore((state) => state.activePageId);
  const pageId = normalizePageId(activePageId);

  if (pageId === "server") {
    return <ServerPage />;
  }

  if (pageId === "proxy") {
    return <ProxyPage />;
  }

  if (pageId === "projects") {
    return <ProjectsPage />;
  }

  if (pageId === "backup") {
    return <BackupMigrationsPage />;
  }

  if (pageId === "settings") {
    return <SettingsPage />;
  }

  return <HomePage />;
}
