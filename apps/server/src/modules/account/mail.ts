import { randomBytes } from "node:crypto";
import type { Transaction } from "@work-system/db";
import { members, passwordResets } from "@work-system/db/schema/account";
import { eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { hash } from "./auth.js";

const smtp = process.env.SMTP_URL;
const from = process.env.SMTP_FROM;
const publicUrl = process.env.WORK_SYSTEM_PUBLIC_URL;
export const mailEnabled = Boolean(
  smtp && from && (publicUrl || process.env.WORK_SYSTEM_INTEGRATED === "1"),
);
const transport =
  smtp && mailEnabled
    ? nodemailer.createTransport(smtp, {
        disableFileAccess: true,
        disableUrlAccess: true,
      })
    : null;
export async function sendLink(
  to: string,
  link: string,
  kind: "invite" | "reset",
) {
  if (!transport) return "disabled";
  const destination =
    process.env.WORK_SYSTEM_INTEGRATED === "1"
      ? new URL(link)
      : new URL(new URL(link).pathname, publicUrl);
  try {
    await transport.sendMail({
      from,
      to,
      subject:
        kind === "invite"
          ? "Join your Work System workspace"
          : "Reset your Work System password",
      text:
        kind === "invite"
          ? `Open this invitation to join your workspace:\n${destination}`
          : `Choose a new password using this link within 24 hours:\n${destination}`,
    });
    return "sent";
  } catch {
    return "failed";
  }
}
export async function resetLink(
  db: Transaction,
  memberId: string,
  origin: string,
) {
  await db
    .select({ id: members.id })
    .from(members)
    .where(eq(members.id, memberId))
    .for("update");
  const token = randomBytes(32).toString("base64url");
  await db.delete(passwordResets).where(eq(passwordResets.memberId, memberId));
  await db.insert(passwordResets).values({
    hash: hash(token),
    memberId,
    expiresAt: new Date(Date.now() + 86400000),
  });
  return new URL(`/reset/${token}`, origin).href;
}
