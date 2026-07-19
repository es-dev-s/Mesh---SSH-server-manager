export type SshProfileListItem = {
  id: string;
  name: string;
  user: string;
  host: string;
  port: number;
  isActive: boolean;
  hasPassword: boolean;
  hasKey: boolean;
};

export type SshProfileRecord = {
  id: string;
  name: string;
  user: string;
  host: string;
  port: number;
  password: string | null;
  keyPath: string | null;
  keyPassphrase: string | null;
  dnsIp: string | null;
};

export type SaveSshProfileInput = {
  id?: string | null;
  name: string;
  user: string;
  host: string;
  port: number;
  password?: string | null;
  keyPath?: string | null;
  keyPassphrase?: string | null;
  dnsIp?: string | null;
  setActive?: boolean;
};
