export const uiPort = 4173;

/** The report's address on this computer. It answers while the control page is running. */
export function reportLink(runId: string): string {
  return `http://127.0.0.1:${String(uiPort)}/report/${runId}/report.html`;
}
