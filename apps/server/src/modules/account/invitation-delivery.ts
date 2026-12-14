import { setTimeout as delay } from "node:timers/promises";
import type { Database } from "@work-system/db";
import { invitations } from "@work-system/db/schema/account";
import { and, eq } from "drizzle-orm";
import { sendLink } from "./mail.ts";

type Invite = { id: string; email: string; link: string | null };
export async function deliverInvitation(db: Database, invite: Invite) {
  // Commit the right to send before contacting SMTP. Retrying after a crash
  // must not send again, including when SMTP already accepted the message.
  const [claim] = await db
    .update(invitations)
    .set({ emailDelivery: "sending", emailAttemptedAt: new Date() })
    .where(
      and(
        eq(invitations.id, invite.id),
        eq(invitations.emailDelivery, "pending"),
      ),
    )
    .returning({ id: invitations.id });
  let waitMs = 50;
  while (true) {
    const outcome = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(invitations)
        .where(eq(invitations.id, invite.id))
        .for("update");
      if (!row) throw new Error("Missing invitation delivery.");
      if (row.emailDelivery === "pending")
        throw new Error("Invitation delivery was not claimed.");
      if (row.emailDelivery !== "sending")
        return row.emailDelivery ?? "disabled";
      // Another sender normally holds this row lock through finalization.
      // A durable claim with no sender after a minute is an unknown SMTP
      // outcome. Keep the link and report failure without attempting a resend.
      if (
        !claim &&
        row.emailAttemptedAt &&
        Date.now() - row.emailAttemptedAt.getTime() < 60_000
      )
        return "waiting" as const;
      const status =
        claim &&
        invite.link &&
        row.status === "pending" &&
        row.expiresAt.getTime() > Date.now()
          ? await sendLink(invite.email, invite.link, "invite")
          : "failed";
      await tx
        .update(invitations)
        .set({ emailDelivery: status })
        .where(eq(invitations.id, invite.id));
      return status;
    });
    if (outcome !== "waiting") return outcome;
    await delay(waitMs);
    waitMs = Math.min(waitMs * 2, 1000);
  }
}
