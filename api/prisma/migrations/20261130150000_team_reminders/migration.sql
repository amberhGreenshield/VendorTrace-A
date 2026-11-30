-- AlterTable: team review reminders (not started / not completed in 7 days).
ALTER TABLE "CaseStage" ADD COLUMN     "startedAt" TIMESTAMP(3),
ADD COLUMN     "lastReminderAt" TIMESTAMP(3),
ADD COLUMN     "reminderCount" INTEGER NOT NULL DEFAULT 0;

-- Backfill: steps already in progress start their 7-day clock at deploy time,
-- and steps already waiting are treated as reminded now, so teams aren't sent
-- a burst of reminders for old cases the moment this goes live.
UPDATE "CaseStage" SET "startedAt" = NOW() WHERE "status" = 'inProgress';
UPDATE "CaseStage" SET "lastReminderAt" = NOW() WHERE "status" IN ('active', 'inProgress');
