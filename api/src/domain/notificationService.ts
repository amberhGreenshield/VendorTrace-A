import { getGraphToken, loadGraphCredentials } from "./graphClient.js";

// ─── Email notifications ────────────────────────────────────────────────────
// Every email goes to ONE person (no shared "To" lines), addressed by name.
//
// How mail is sent is controlled by NOTIFICATION_MODE:
//   log  (default) — nothing is sent; the message is written to the API log.
//   test           — every message goes to NOTIFICATION_TEST_EMAIL only, with
//                    the real recipient shown in the subject. Use this to
//                    check sending end to end before real users get mail.
//   live           — sent to the real recipients.
// test/live send through Microsoft Graph `sendMail` from the shared mailbox
// NOTIFICATION_SENDER (e.g. vendortrace@greenshield.ca), using the same app
// identity as SharePoint (see graphClient.ts). That identity needs the Graph
// application permission Mail.Send, restricted by Exchange to that mailbox.

export interface Recipient {
  email: string;
  name?: string;
}

export type NotificationMode = "log" | "test" | "live";

export function notificationMode(env = process.env): NotificationMode {
  const m = env.NOTIFICATION_MODE?.trim().toLowerCase();
  return m === "test" || m === "live" ? m : "log";
}

interface OutgoingEmail {
  to: Recipient;
  subject: string;
  body: string;
}

async function graphSendMail(sender: string, to: string, subject: string, body: string): Promise<void> {
  const token = await getGraphToken(loadGraphCredentials());
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: "Text", content: body },
        toRecipients: [{ emailAddress: { address: to } }],
      },
      saveToSentItems: true,
    }),
  });
  // Graph answers 202 Accepted: handed to Exchange, not proof of delivery.
  if (res.status !== 202) throw new Error(`sendMail failed: ${res.status} ${await res.text()}`);
}

/** Sends (or logs) one email to one person. Throws if a real send fails. */
async function deliver(email: OutgoingEmail): Promise<void> {
  const mode = notificationMode();
  const sender = process.env.NOTIFICATION_SENDER?.trim();
  const testTo = process.env.NOTIFICATION_TEST_EMAIL?.trim();

  if (mode === "log" || !sender || (mode === "test" && !testTo)) {
    if (mode !== "log") console.warn(`NOTIFICATION_MODE=${mode} but NOTIFICATION_SENDER${mode === "test" ? "/NOTIFICATION_TEST_EMAIL" : ""} isn't set — logging instead of sending.`);
    console.log(`[EMAIL ${mode === "log" ? "LOG" : "NOT SENT"}] To: ${email.to.email}\nSubject: ${email.subject}\n${email.body}\n`);
    return;
  }
  if (mode === "test") {
    await graphSendMail(sender, testTo!, `[TEST → ${email.to.email}] ${email.subject}`, email.body);
    return;
  }
  await graphSendMail(sender, email.to.email, email.subject, email.body);
}

/**
 * One email per recipient. A failure for one person doesn't stop the rest;
 * throws only if nobody could be emailed, so callers (e.g. reminder jobs)
 * can retry later without re-sending to people who already got it.
 */
async function sendToEach(recipients: Recipient[], build: (r: Recipient) => { subject: string; body: string }): Promise<number> {
  const byEmail = new Map<string, Recipient>();
  for (const r of recipients) {
    const email = r.email?.trim().toLowerCase();
    if (email && !byEmail.has(email)) byEmail.set(email, { ...r, email });
  }
  const unique = Array.from(byEmail.values());
  let sent = 0;
  const errors: unknown[] = [];
  for (const r of unique) {
    try {
      await deliver({ to: r, ...build(r) });
      sent++;
    } catch (err) {
      errors.push(err);
      console.error(`Email to ${r.email} failed:`, err instanceof Error ? err.message : err);
    }
  }
  if (unique.length > 0 && sent === 0) throw new Error(`No emails could be sent (${errors.length} failed)`);
  return sent;
}

function greeting(r: Recipient): string {
  const first = r.name?.trim().split(/\s+/)[0];
  return first ? `Hi ${first},` : "Hi,";
}

/** Link back into the app, when APP_URL is configured (e.g. https://<your-static-web-app>). */
function appLink(): string {
  const url = process.env.APP_URL?.trim();
  return url ? `\nOpen VendorTrace: ${url}\n` : "";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Sent when a case's stage becomes active for a team — i.e. it's now sitting in their queue. */
export async function notifyCaseReadyForTeam(params: {
  teamName: string;
  recipients: Recipient[];
  caseNumber: string;
  vendorName: string;
}): Promise<void> {
  const { teamName, recipients, caseNumber, vendorName } = params;
  await sendToEach(recipients, (r) => ({
    subject: `[${teamName}] New case ready for review — ${vendorName} (${caseNumber})`,
    body:
      `${greeting(r)}\n\n` +
      `A case has reached the ${teamName} team's queue and is ready for review.\n\n` +
      `Vendor: ${vendorName}\n` +
      `Case: ${caseNumber}\n\n` +
      `Open VendorTrace, go to Team Dashboard → New Cases, and click Start when your team picks it up.\n` +
      appLink(),
  }));
}

/**
 * Sent to a team that owns an assessment (Privacy → PIA, Data/AI → DIA,
 * Security Governance → UpGuard) when the business owner marks it complete.
 */
export async function notifyAssessmentCompleted(params: {
  teamName: string;
  recipients: Recipient[];
  caseNumber: string;
  vendorName: string;
  assessmentLabel: string;
  completedBy: string;
}): Promise<void> {
  const { teamName, recipients, caseNumber, vendorName, assessmentLabel, completedBy } = params;
  await sendToEach(recipients, (r) => ({
    subject: `[${teamName}] ${assessmentLabel} marked complete — ${vendorName} (${caseNumber})`,
    body:
      `${greeting(r)}\n\n` +
      `The business owner has marked the ${assessmentLabel} complete on their side.\n\n` +
      `Vendor: ${vendorName}\n` +
      `Case: ${caseNumber}\n` +
      `Marked complete by: ${completedBy}\n` +
      appLink(),
  }));
}

/** Sent to the same teams if the business owner un-marks it (e.g. they need to revise it). */
export async function notifyAssessmentReopened(params: {
  teamName: string;
  recipients: Recipient[];
  caseNumber: string;
  vendorName: string;
  assessmentLabel: string;
  reopenedBy: string;
}): Promise<void> {
  const { teamName, recipients, caseNumber, vendorName, assessmentLabel, reopenedBy } = params;
  await sendToEach(recipients, (r) => ({
    subject: `[${teamName}] ${assessmentLabel} reopened — ${vendorName} (${caseNumber})`,
    body:
      `${greeting(r)}\n\n` +
      `The business owner has un-marked the ${assessmentLabel} as complete — they're still working on it.\n\n` +
      `Vendor: ${vendorName}\n` +
      `Case: ${caseNumber}\n` +
      `Reopened by: ${reopenedBy}\n` +
      appLink(),
  }));
}

/** Reminder to the business owner listing every assessment that's overdue on one case. */
export async function sendAssessmentReminder(params: {
  to: string;
  businessOwner: string;
  caseNumber: string;
  vendorName: string;
  overdue: { label: string; daysOutstanding: number; fileUrl?: string | null }[];
}): Promise<void> {
  const { to, businessOwner, caseNumber, vendorName, overdue } = params;
  const lines = overdue
    .map((a) => `  • ${a.label} — assigned ${plural(a.daysOutstanding, "day")} ago${a.fileUrl ? `\n    ${a.fileUrl}` : ""}`)
    .join("\n");
  await sendToEach([{ email: to, name: businessOwner }], (r) => ({
    subject: `Reminder: ${overdue.length === 1 ? overdue[0].label : `${overdue.length} assessments`} still to complete — ${vendorName} (${caseNumber})`,
    body:
      `${greeting(r)}\n\n` +
      `This is a reminder that the following assessment${overdue.length === 1 ? " is" : "s are"} still waiting for you on ${vendorName} (${caseNumber}):\n\n` +
      `${lines}\n\n` +
      `Once you've finished, open the case in VendorTrace and click "Mark complete" so the reviewing team is notified. ` +
      `You'll get a reminder like this every 7 days until then.\n` +
      appLink(),
  }));
}

/**
 * Reminder to every member of a team whose review step has stalled:
 *   notStarted   — sitting in their New Cases, not started;
 *   notCompleted — In Progress, not completed.
 * Returns how many people were emailed.
 */
export async function sendTeamReminder(params: {
  teamName: string;
  recipients: Recipient[];
  caseNumber: string;
  vendorName: string;
  kind: "notStarted" | "notCompleted";
  daysWaiting: number;
}): Promise<number> {
  const { teamName, recipients, caseNumber, vendorName, kind, daysWaiting } = params;
  const days = plural(daysWaiting, "day");
  return sendToEach(recipients, (r) => ({
    subject:
      kind === "notStarted"
        ? `[${teamName}] Reminder: ${vendorName} (${caseNumber}) waiting ${days} to be started`
        : `[${teamName}] Reminder: ${vendorName} (${caseNumber}) in progress for ${days}`,
    body:
      `${greeting(r)}\n\n` +
      (kind === "notStarted"
        ? `${vendorName} (${caseNumber}) has been in the ${teamName} team's New Cases for ${days} and hasn't been started yet.\n\n` +
          `Open VendorTrace, go to Team Dashboard → New Cases, and click Start when your team picks it up.`
        : `${vendorName} (${caseNumber}) has been In Progress with the ${teamName} team for ${days}.\n\n` +
          `Open VendorTrace, go to Team Dashboard → In Progress, and click Complete when your team's review is done.`) +
      ` You'll get a reminder like this every 7 days until it moves on.\n` +
      appLink(),
  }));
}
