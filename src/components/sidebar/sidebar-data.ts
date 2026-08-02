import type { LucideIcon } from "lucide-react";
import { Home, Layers, Server, Globe, Settings, Archive, Box, Network, HardDriveUpload } from "lucide-react";
import type { PageId } from "../../pages/page-config";

export type SidebarItem = {
  id: PageId;
  label: string;
  icon: LucideIcon;
};

export const sidebarNavItems: SidebarItem[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "server", label: "Server", icon: Server },
  { id: "projects", label: "Projects", icon: Layers },
  { id: "apps", label: "Apps", icon: Box },
  { id: "import", label: "Import", icon: HardDriveUpload },
  { id: "backup", label: "Backup", icon: Archive },
  { id: "proxy", label: "Proxy", icon: Globe },
  { id: "loadbalancer", label: "Load Balancer", icon: Network },
];

export const sidebarFooterItems: SidebarItem[] = [
  { id: "settings", label: "Settings", icon: Settings },
];
