/** Shared EC2 display and download helpers (plain module: safe for server and client). */

export const dash = "–";

/** UTC timestamp matching components/vpc/NetworkResourcePage.tsx. */
export function when(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function formatHourly(rate: number): string {
  if (rate === 0) return "$0.0000/hr";
  if (rate < 0.001) return `$${rate.toFixed(5)}/hr`;
  return `$${rate.toFixed(4)}/hr`;
}

export function formatMonthly(hourly: number): string {
  return `$${(hourly * 730).toFixed(2)}/mo`;
}

/** Trigger a browser file download for generated private key material. */
export function downloadTextFile(fileName: string, content: string, mime = "application/x-pem-file"): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
