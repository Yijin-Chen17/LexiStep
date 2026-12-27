import type { StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isRecord } from '../../../shared/validation.ts';

type Upload = (revision: number, serialized: string) => Promise<number>;

// A draft is still mutable. Only freeze it when the user pauses or submits.
export function createAccountProgress(revision: number, saved: string | null, upload: Upload) {
  let wanted = saved;
  let queue = Promise.resolve(true);
  let draft: StudySnapshot | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let replacing = false;
  let uploading = false;

  function enqueue(serialized: string, replace = false) {
    if (!replace) wanted = serialized;
    queue = queue.then(async () => {
      if (!replace && wanted !== serialized) return true;
      if (saved !== serialized) {
        uploading = true;
        try {
          revision = await upload(revision, serialized);
          saved = serialized;
        } catch {
          // Keep the last confirmed revision for the next attempt.
          return false;
        } finally {
          uploading = false;
        }
      }
      if (replace) wanted = saved;
      return true;
    });
    return queue;
  }

  function clearDraft() {
    clearTimeout(timer);
    timer = undefined;
    draft = undefined;
  }

  function save(snapshot: StudySnapshot) {
    if (replacing) return Promise.resolve(false);
    clearDraft();
    return enqueue(JSON.stringify(snapshot));
  }

  function flushDraft() {
    if (draft) void save(draft);
  }

  return {
    save,
    flushDraft,
    scheduleDraft(snapshot: StudySnapshot) {
      clearTimeout(timer);
      draft = snapshot;
      timer = setTimeout(flushDraft, 300);
    },
    get dirty() { return !!draft || replacing || uploading || wanted !== saved; },
    // Imports, deletions and plan changes take effect only after a successful write.
    async replace(next: StudySnapshot) {
      if (replacing) return false;
      flushDraft();
      replacing = true;
      try {
        return await enqueue(JSON.stringify(next), true);
      } finally {
        replacing = false;
      }
    },
    async flush() {
      flushDraft();
      await queue;
      if (!replacing && wanted !== null && wanted !== saved) await enqueue(wanted);
      return !draft && !replacing && !uploading && wanted === saved;
    },
  };
}

function hasEntries(value: unknown) {
  return Array.isArray(value) ? value.length > 0 : isRecord(value) && Object.keys(value).length > 0;
}

function hasStudy(data: StudySnapshot) {
  if (data.daily?.normal || data.daily?.review || data.greDaily?.answered || data.quiz || hasEntries(data.speakingHistory) ||
      hasEntries(data.checkins) || hasEntries(data.history) || hasEntries(data.greHistory) || hasEntries(data.imports)) return true;
  return Object.values(data.decks).some((item) => {
    if (!isRecord(item)) return false;
    if (item.offset || isRecord(item.learning) || isRecord(item.learnedToday)) return true;
    if ([item.memory, item.difficult, item.meanings, item.mistakes].some(hasEntries)) return true;
    return [item.normal, item.review].some((round) =>
      isRecord(round) && (round.input || round.feedback || hasEntries(round.results)));
  });
}

export function guestImport(current: StudySnapshot, guest: StudySnapshot): StudySnapshot | null {
  if (hasStudy(current) || (!hasStudy(guest) && (!guest.plan || current.plan))) return null;
  return {
    ...guest,
    plan: current.plan ?? guest.plan,
    greGoal: current.greGoal ?? guest.greGoal,
    daily: current.plan && current.plan.timeZone !== guest.plan?.timeZone ? current.daily : guest.daily,
  };
}
