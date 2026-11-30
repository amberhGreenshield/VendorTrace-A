import { prisma } from "../db.js";
import { TEAM_LABELS, TeamKey } from "./schema.js";
import type { Recipient } from "./notificationService.js";

/**
 * Everyone on a team who should get its emails: active users linked to the
 * team (Saviynt roles are copied into TeamMember at each sign-in). People who
 * have never signed in aren't in the database yet, so they get nothing.
 */
export async function teamRecipients(teamKey: TeamKey): Promise<Recipient[]> {
  const team = await prisma.team.findUnique({
    where: { name: TEAM_LABELS[teamKey] },
    include: { members: { include: { user: true } } },
  });
  return (team?.members ?? [])
    .filter((m: any) => m.user.active !== false && m.user.email)
    .map((m: any) => ({ email: m.user.email as string, name: m.user.name as string }));
}
