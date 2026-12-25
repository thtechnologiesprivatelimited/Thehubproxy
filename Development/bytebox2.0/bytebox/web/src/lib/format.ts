export function formatBytes(bytes: number): string {
  if (bytes < 0) return "Unlimited";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

export function quotaLabel(used: number, quota: number): string {
  return quota < 0
    ? `${formatBytes(used)} used · Unlimited`
    : `${formatBytes(used)} of ${formatBytes(quota)}`;
}

export function quotaPct(used: number, quota: number): number {
  if (quota <= 0) return 4;
  return Math.min(100, Math.round((used / quota) * 100));
}
