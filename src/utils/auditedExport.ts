import type { ThreeLevelAuditReport } from '../types/cluster';
import { apiFetch } from './apiFetch';

export interface AuditedExportEventDetail {
  ok: boolean;
  filename: string;
  error?: string;
  report?: ThreeLevelAuditReport;
}

export const AUDIT_EXPORT_EVENT = 'stratafi:audit-export';

function emitExportAuditEvent(detail: AuditedExportEventDetail): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<AuditedExportEventDetail>(AUDIT_EXPORT_EVENT, { detail })
    );
  }
}

function performBrowserDownload(
  filename: string,
  content: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Central export gate for ALL StrataFi exports (.rsc, .json, .csv, .yml, .ps1, .bat, etc.).
 * Runs the hardwired server-side 3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit
 * before allowing any file download and blocks the export if any level fails.
 */
export async function downloadAuditedFile(
  filename: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8'
): Promise<boolean> {
  try {
    const res = await apiFetch('/api/audit/verify-export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename,
        content,
        exportType: mimeType,
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      report?: ThreeLevelAuditReport;
      stampedContent?: string;
    } | null;

    if (!res.ok || !data?.ok || typeof data.stampedContent !== 'string') {
      emitExportAuditEvent({
        ok: false,
        filename,
        error:
          data?.error ??
          'Export durch 3-Level Anti-Regression/Stub/Mockup Audit blockiert.',
        report: data?.report,
      });
      return false;
    }

    performBrowserDownload(filename, data.stampedContent, mimeType);
    emitExportAuditEvent({
      ok: true,
      filename,
      report: data.report,
    });
    return true;
  } catch {
    emitExportAuditEvent({
      ok: false,
      filename,
      error:
        '3-Level Export-Audit-Server nicht erreichbar — Export aus Sicherheitsgründen blockiert.',
    });
    return false;
  }
}
