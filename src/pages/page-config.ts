export type PageId = "home" | "server" | "proxy" | "projects" | "backup" | "settings";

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
  backup: {
    id: "backup",
    title: "Backup & Migrations",
    description: "PostgreSQL and Redis backups with restore when a database dies.",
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
