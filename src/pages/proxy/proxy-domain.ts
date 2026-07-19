export const DEFAULT_PROXY_BASE_DOMAIN = "salesradar.live";

export function normalizeSubdomain(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
}

export function buildFullDomain(subdomain: string, baseDomain = DEFAULT_PROXY_BASE_DOMAIN): string {
  const slug = normalizeSubdomain(subdomain);
  const base = baseDomain.trim().toLowerCase();
  return slug && base ? `${slug}.${base}` : base || slug;
}

export function validateSubdomain(
  subdomain: string,
  baseDomain = DEFAULT_PROXY_BASE_DOMAIN,
): string | null {
  const slug = normalizeSubdomain(subdomain);
  if (!slug) {
    return "Choose a subdomain name (e.g. api, staging).";
  }
  if (!baseDomain.trim()) {
    return "Base domain is not configured on this server.";
  }
  if (slug.length > 63) {
    return "Subdomain must be 63 characters or fewer.";
  }
  if (slug.startsWith("-") || slug.endsWith("-")) {
    return "Subdomain cannot start or end with a hyphen.";
  }
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return "Use letters, numbers, and hyphens only.";
  }
  return null;
}

export function validateCustomDomain(domain: string): string | null {
  const value = domain.trim().toLowerCase();
  if (!value) return "Enter a domain name.";
  if (value.length > 253) return "Domain must be 253 characters or fewer.";
  if (value.includes("..") || value.startsWith(".") || value.endsWith(".")) {
    return "Invalid domain format.";
  }
  for (const label of value.split(".")) {
    if (!label || label.length > 63) return "Invalid domain label.";
    if (!/^[a-z0-9-]+$/.test(label)) {
      return "Use letters, numbers, dots, and hyphens only.";
    }
    if (label.startsWith("-") || label.endsWith("-")) {
      return "Domain labels cannot start or end with a hyphen.";
    }
  }
  if (!value.includes(".")) {
    return "Enter a full domain (e.g. app.example.com).";
  }
  return null;
}

export function suggestSubdomainFromAppName(name: string): string {
  const slug = normalizeSubdomain(name.replace(/_/g, "-"));
  if (!slug) return "app";
  const parts = slug.split("-").filter(Boolean);
  const serverPrefix = parts[0]?.length === 8 && /^[a-f0-9]+$/.test(parts[0]) ? parts.slice(1) : parts;
  return serverPrefix.join("-").slice(0, 48) || "app";
}

export function cloudflareRecordName(fullDomain: string, baseDomain = DEFAULT_PROXY_BASE_DOMAIN): string {
  const domain = fullDomain.trim().toLowerCase();
  const base = baseDomain.trim().toLowerCase();
  if (base && domain === base) return "@";
  if (base && domain.endsWith(`.${base}`)) {
    return domain.slice(0, -(base.length + 1));
  }
  return domain.split(".")[0] ?? domain;
}

/** Lines safe to paste into a bash terminal (skip Mesh comment headers). */
export function executableApplyCommands(commands: string[]): string[] {
  return commands.filter((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith("#");
  });
}

/** @deprecated Use baseDomain from proxy overview */
export const PROXY_BASE_DOMAIN = DEFAULT_PROXY_BASE_DOMAIN;
