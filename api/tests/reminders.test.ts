import { test } from "node:test";
import assert from "node:assert/strict";
import { teamReminderDue } from "../src/domain/reminderRules.js";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-10T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const s = { firstAfterDays: 7, repeatEveryDays: 7 };
const stage = (o: Partial<Parameters<typeof teamReminderDue>[0]>) =>
  ({ id: 1, status: "active", activatedAt: null, startedAt: null, lastReminderAt: null, ...o });

test("not started: due 7 days after the case reached the team", () => {
  assert.equal(teamReminderDue(stage({ activatedAt: ago(6) }), now, s), null);
  assert.equal(teamReminderDue(stage({ activatedAt: ago(7) }), now, s)?.kind, "notStarted");
});

test("not completed: clock starts when the team clicked Start", () => {
  assert.equal(teamReminderDue(stage({ status: "inProgress", activatedAt: ago(20), startedAt: ago(3) }), now, s), null);
  assert.equal(teamReminderDue(stage({ status: "inProgress", activatedAt: ago(20), startedAt: ago(8) }), now, s)?.kind, "notCompleted");
  // older cases without startedAt fall back to when the step became active
  assert.equal(teamReminderDue(stage({ status: "inProgress", activatedAt: ago(9) }), now, s)?.kind, "notCompleted");
});

test("repeats every 7 days after the last reminder", () => {
  assert.equal(teamReminderDue(stage({ activatedAt: ago(30), lastReminderAt: ago(6) }), now, s), null);
  assert.ok(teamReminderDue(stage({ activatedAt: ago(30), lastReminderAt: ago(7) }), now, s));
});

test("no reminders for pending, completed or skipped steps", () => {
  for (const status of ["pending", "completed", "skipped"]) {
    assert.equal(teamReminderDue(stage({ status, activatedAt: ago(30) }), now, s), null);
  }
});
