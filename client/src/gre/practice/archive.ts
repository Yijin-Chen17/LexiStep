import type { GreSession } from '../types.ts';

// The progress endpoint accepts 4 MiB for the active round, attempts and
// history combined. Keep the newest reports that fit in a quarter of it.
const maxReports = 20;
const maxBytes = 1024 * 1024;
const encoder = new TextEncoder();

function reportOnly(session: GreSession) {
  if (!session.archive && !session.selections && !session.pendingTimes && !session.notes) return session;
  const report = { ...session };
  delete report.archive;
  delete report.selections;
  delete report.pendingTimes;
  delete report.notes;
  return report;
}

// The displaced round may be a previous local session or a completed round
// from another device. Neither an unfinished draft nor the active ID is history.
export function withArchive(active: GreSession, displaced?: GreSession): GreSession {
  const candidates = new Map<string, GreSession>();
  function include(report: GreSession) {
    if (report?.completed !== true || typeof report.id !== 'string' || !report.id ||
        report.id === active.id || !Array.isArray(report.queue)) return;
    const prior = candidates.get(report.id);
    if (!prior || (report.updatedAt ?? 0) > (prior.updatedAt ?? 0)) candidates.set(report.id, report);
  }
  if (displaced) include(displaced);
  for (const reports of [active.archive, displaced?.archive]) {
    if (Array.isArray(reports)) reports.forEach(include);
  }
  const ordered = [...candidates.values()].sort((a, b) =>
    (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id));
  let bytes = 2;
  const archive: GreSession[] = [];
  for (const item of ordered) {
    const report = reportOnly(item);
    const size = encoder.encode(JSON.stringify(report)).byteLength + (archive.length ? 1 : 0);
    if (bytes + size > maxBytes) continue;
    archive.push(report);
    bytes += size;
    if (archive.length === maxReports) break;
  }
  if (!archive.length && active.archive === undefined) return active;
  if (Array.isArray(active.archive) && archive.length === active.archive.length && archive.every((item, index) => active.archive?.[index] === item)) {
    return active;
  }
  return { ...active, archive };
}
