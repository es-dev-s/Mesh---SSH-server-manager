export type PageId =
  | "home"
  | "server"
  | "proxy"
  | "projects"
  | "apps"
  | "backup"
  | "loadbalancer"
  | "import"
  | "settings";

export type PageMeta = {
  id: PageId;
  title: string;
  description: string;
};

export const pages: Record<PageId, PageMeta> = {
  home: {
    id: "home",
    title: "Home",
    description: "Your main workspace overview.",
  },
  server: {
    id: "server",
    title: "Server",
    description: "Manage connections, status, and server configuration.",
  },
  proxy: {
    id: "proxy",
    title: "Proxy",
    description: "Manage nginx reverse-proxy mappings and domain setup.",
  },
  projects: {
    id: "projects",
    title: "Projects",
    description: "Railway-style workspace for deployments, PostgreSQL, and Redis.",
  },
  apps: {
    id: "apps",
    title: "Apps",
    description: "Install and manage production packages on your Linux server.",
  },
  backup: {
    id: "backup",
    title: "Backup & Migrations",
    description: "PostgreSQL and Redis backups with restore when a database dies.",
  },
  loadbalancer: {
    id: "loadbalancer",
    title: "Load Balancer",
    description: "Distribute traffic across upstream services.",
  },
  import: {
    id: "import",
    title: "Import",
    description: "Upload and download files and folders between your device and the server.",
  },
  settings: {
    id: "settings",
    title: "Settings",
    description: "Manage SSH server profiles and active connection.",
  },
};

export function getPageMeta(pageId: PageId): PageMeta {
  return pages[pageId] ?? pages.home;
}

/** Legacy page ids from older builds — map to Projects. */
export function normalizePageId(pageId: string): PageId {
  if (pageId === "deploy" || pageId === "database") return "projects";
  if (pageId in pages) return pageId as PageId;
  return "home";
}
