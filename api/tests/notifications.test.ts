// Email sending (api/src/domain/notificationService.ts) with Graph mocked.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { notifyCaseReadyForTeam, sendTeamReminder, notificationMode } from "../src/domain/notificationService.js";

const realFetch = globalThis.fetch;
let sent: { url: string; body: any }[] = [];
let failFor = new Set<string>();
const env = { ...process.env };

beforeEach(() => {
  sent = [];
  failFor = new Set();
  process.env.GRAPH_TENANT_ID = "tenant";
  process.env.GRAPH_CLIENT_ID = "client";
  process.env.GRAPH_CLIENT_SECRET = "secret";
  process.env.NOTIFICATION_SENDER = "vendortrace@greenshield.ca";
  process.env.APP_URL = "https://vendortrace.example";
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.includes("/oauth2/v2.0/token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }), { status: 200 });
    const body = JSON.parse(String(init?.body));
    const to = body.message.toRecipients[0].emailAddress.address;
    if (failFor.has(to)) return new Response("nope", { status: 500 });
    sent.push({ url, body });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env = { ...env };
});

const team = [
  { email: "ashwini@greenshield.ca", name: "Ashwini Rai" },
  { email: "winnie@greenshield.ca", name: "Winnie Choi" },
  { email: "Winnie@greenshield.ca", name: "Winnie Choi" }, // duplicate, different case
];

test("defaults to log mode (nothing sent)", async () => {
  delete process.env.NOTIFICATION_MODE;
  assert.equal(notificationMode(), "log");
  await notifyCaseReadyForTeam({ teamName: "Privacy", recipients: team, caseNumber: "#3004", vendorName: "Northwind" });
  assert.equal(sent.length, 0);
});

test("live: one email per person, addressed by first name, sent from the shared mailbox", async () => {
  process.env.NOTIFICATION_MODE = "live";
  await notifyCaseReadyForTeam({ teamName: "Privacy", recipients: team, caseNumber: "#3004", vendorName: "Northwind" });
  assert.equal(sent.length, 2);
  assert.ok(sent.every((m) => m.url.includes("/users/vendortrace%40greenshield.ca/sendMail")));
  assert.deepEqual(sent.map((m) => m.body.message.toRecipients.length), [1, 1]);
  assert.match(sent[0].body.message.body.content, /^Hi Ashwini,/);
  assert.match(sent[1].body.message.body.content, /^Hi Winnie,/);
});

test("test mode: everything goes to the test address only", async () => {
  process.env.NOTIFICATION_MODE = "test";
  process.env.NOTIFICATION_TEST_EMAIL = "amber.hashwani@greenshield.ca";
  await sendTeamReminder({ teamName: "Privacy", recipients: team, caseNumber: "#3004", vendorName: "Northwind", kind: "notStarted", daysWaiting: 7 });
  assert.equal(sent.length, 2);
  assert.ok(sent.every((m) => m.body.message.toRecipients[0].emailAddress.address === "amber.hashwani@greenshield.ca"));
  assert.match(sent[0].body.message.subject, /^\[TEST → ashwini@greenshield.ca\] \[Privacy\] Reminder: Northwind \(#3004\) waiting 7 days to be started/);
});

test("one failure doesn't stop the others; all failing throws", async () => {
  process.env.NOTIFICATION_MODE = "live";
  failFor = new Set(["ashwini@greenshield.ca"]);
  const n = await sendTeamReminder({ teamName: "Privacy", recipients: team, caseNumber: "#3004", vendorName: "Northwind", kind: "notCompleted", daysWaiting: 8 });
  assert.equal(n, 1);
  failFor = new Set(["ashwini@greenshield.ca", "winnie@greenshield.ca"]);
  await assert.rejects(sendTeamReminder({ teamName: "Privacy", recipients: team, caseNumber: "#3004", vendorName: "Northwind", kind: "notCompleted", daysWaiting: 8 }));
});
