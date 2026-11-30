// Pure timing rules for review-team reminders (no database access, easy to test).

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StageRow {
  id: number;
  status: string;
  activatedAt: Date | null;
  startedAt: Date | null;
  lastReminderAt: Date | null;
}

/** Pure: which reminder (if any) is due for this stage at `now`. */
export function teamReminderDue(
  stage: StageRow,
  now: Date,
  s: { firstAfterDays: number; repeatEveryDays: number }
): { kind: "notStarted" | "notCompleted"; since: Date } | null {
  let kind: "notStarted" | "notCompleted";
  let since: Date | null;
  if (stage.status === "active") {
    kind = "notStarted";
    since = stage.activatedAt;
  } else if (stage.status === "inProgress") {
    kind = "notCompleted";
    since = stage.startedAt ?? stage.activatedAt; // older cases have no startedAt
  } else {
    return null;
  }
  if (!since) return null;
  const due = stage.lastReminderAt
    ? now.getTime() - stage.lastReminderAt.getTime() >= s.repeatEveryDays * DAY_MS
    : now.getTime() - since.getTime() >= s.firstAfterDays * DAY_MS;
  return due ? { kind, since } : null;
}

