import { prisma } from "../db.js";
import { TEAM_LABELS, TeamKey } from "../domain/schema.js";
import { sendTeamReminder } from "../domain/notificationService.js";
import { teamRecipients } from "../domain/teamRecipients.js";
import { reminderSettings } from "./assessmentReminders.js";
import { teamReminderDue } from "../domain/reminderRules.js";

// ─── Review-team reminders ──────────────────────────────────────────────────
// A team's review step that has stalled gets a reminder to every member of
// that team (one email each):
//   notStarted   — the case has sat in the team's New Cases (stage "active")
//                  for 7 days since it arrived (activatedAt);
//   notCompleted — the team clicked Start (stage "inProgress") but hasn't
//                  completed it 7 days after starting (startedAt).
// Then again every 7 days until the step moves on. Same timing settings as
// the Business Owner reminders (REMINDER_FIRST_AFTER_DAYS /
// REMINDER_REPEAT_EVERY_DAYS); TEAM_REMINDERS_ENABLED=false turns it off.
//
// Safe to run often and on several instances: each stage is "claimed" with a
// conditional update before emailing, and the claim is undone if nobody
// could be emailed, so the next run retries.

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TeamReminderRunResult {
  stagesChecked: number;
  remindersSent: number;
  emailsSent: number;
  skippedNoRecipients: string[];
  failed: string[];
}

export async function runTeamReminders(now: Date = new Date()): Promise<TeamReminderRunResult> {
  const settings = reminderSettings();
  const result: TeamReminderRunResult = { stagesChecked: 0, remindersSent: 0, emailsSent: 0, skippedNoRecipients: [], failed: [] };

  const stages = await prisma.caseStage.findMany({
    where: { status: { in: ["active", "inProgress"] }, case: { overallStatus: { in: ["new", "inProgress"] } } },
    include: { case: true },
  });

  for (const stage of stages as any[]) {
    result.stagesChecked++;
    const due = teamReminderDue(stage, now, settings);
    if (!due) continue;
    const label = `${stage.case.caseNumber}/${stage.stageKey}`;

    // Claim: only succeeds if nobody reminded (or moved) this stage since we read it.
    const { count } = await prisma.caseStage.updateMany({
      where: { id: stage.id, status: stage.status, lastReminderAt: stage.lastReminderAt },
      data: { lastReminderAt: now, reminderCount: { increment: 1 } },
    });
    if (count !== 1) continue;

    const teamKey = stage.team as TeamKey;
    const recipients = await teamRecipients(teamKey);
    if (recipients.length === 0) {
      // Keep the claim so we don't re-check every hour; logged for follow-up.
      result.skippedNoRecipients.push(label);
      continue;
    }
    try {
      const sent = await sendTeamReminder({
        teamName: TEAM_LABELS[teamKey] ?? stage.team,
        recipients,
        caseNumber: stage.case.caseNumber,
        vendorName: stage.case.vendorName,
        kind: due.kind,
        daysWaiting: Math.floor((now.getTime() - due.since.getTime()) / DAY_MS),
      });
      result.remindersSent++;
      result.emailsSent += sent;
    } catch (err) {
      console.error(`Team reminder for ${label} failed:`, err instanceof Error ? err.message : err);
      result.failed.push(label);
      await prisma.caseStage.updateMany({
        where: { id: stage.id, lastReminderAt: now },
        data: { lastReminderAt: stage.lastReminderAt, reminderCount: { decrement: 1 } },
      });
    }
  }
  return result;
}

/** Runs shortly after startup and then hourly, alongside the Business Owner reminders. */
export function startTeamReminderScheduler(): void {
  if (process.env.TEAM_REMINDERS_ENABLED === "false" || process.env.REMINDERS_ENABLED === "false") {
    console.log("Team reminders: disabled.");
    return;
  }
  const tick = () =>
    runTeamReminders()
      .then((r) => {
        if (r.remindersSent || r.skippedNoRecipients.length || r.failed.length) console.log("Team reminders:", JSON.stringify(r));
      })
      .catch((err) => console.error("Team reminder run failed:", err));
  setTimeout(tick, 90_000).unref();
  setInterval(tick, 60 * 60_000).unref();
}
