export type TransferProgress = {
  direction: "upload" | "download" | string;
  phase: string;
  bytesTransferred: number;
  bytesTotal: number;
  percent: number;
  currentItem: string;
  message: string;
};

export type TransferResult = {
  success: boolean;
  direction: string;
  itemsSucceeded: number;
  itemsFailed: number;
  remotePaths: string[];
  localPaths: string[];
  message: string;
};

export type TransferUploadInput = {
  localPaths: string[];
  remoteDirectory: string;
};

export type TransferDownloadInput = {
  remotePaths: string[];
  localDirectory: string;
};

export const TRANSFER_PROGRESS_EVENT = "import://transfer-progress";

export function formatTransferBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTransferSpeed(bytesPerSec: number): string {
  return `${formatTransferBytes(bytesPerSec)}/s`;
}
