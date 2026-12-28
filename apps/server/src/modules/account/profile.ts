import { createHash } from "node:crypto";
import { ResizeFit, Transformer } from "@napi-rs/image";
import type { Transaction } from "@work-system/db";
import { account, avatars, user } from "@work-system/db/schema/account";
import { verifyPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { CommandError } from "../../registry.js";
import { principal, type RequestState } from "./auth.js";

export async function avatarResponse(
  tx: Transaction,
  state: RequestState,
  memberId: string,
) {
  await principal(tx, state);
  const [photo] = await tx
    .select()
    .from(avatars)
    .where(eq(avatars.memberId, memberId));
  if (!photo) throw new CommandError("not_found", "Photo not found.", 404);
  return new Response(Buffer.from(photo.data, "base64"), {
    headers: {
      "content-type": "image/webp",
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function confirmPassword(
  db: Transaction,
  memberId: string,
  password: string,
) {
  const [row] = await db
    .select({ password: account.password })
    .from(account)
    .where(
      and(eq(account.userId, memberId), eq(account.providerId, "credential")),
    );
  if (
    !row?.password ||
    !(await verifyPassword({ hash: row.password, password }))
  )
    throw new CommandError("invalid_credentials", "Incorrect password.", 403);
}
export async function avatar(
  db: Transaction,
  id: string,
  photo: string | null,
) {
  if (photo === null) {
    await db.delete(avatars).where(eq(avatars.memberId, id));
    await db.update(user).set({ image: null }).where(eq(user.id, id));
    return;
  }
  const body = photo.match(
    /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/,
  )?.[1];
  if (!body)
    throw new CommandError(
      "invalid_photo",
      "Choose a PNG, JPEG or WebP image.",
    );
  const bytes = Buffer.from(body, "base64");
  if (bytes.length > 5 * 1024 * 1024)
    throw new CommandError("invalid_photo", "Photos can be up to 5 MB.");
  let encoded: Buffer;
  try {
    const image = new Transformer(bytes);
    const info = await image.metadata();
    if (
      !["png", "jpeg", "jpg", "webp"].includes(info.format.toLowerCase()) ||
      info.width * info.height > 48000000
    )
      throw new Error("Unsupported image");
    encoded = await image
      .resize({ width: 256, height: 256, fit: ResizeFit.Cover })
      .webp(85);
  } catch {
    throw new CommandError(
      "invalid_photo",
      "Choose a valid PNG, JPEG or WebP image.",
    );
  }
  const data = encoded.toString("base64");
  await db
    .insert(avatars)
    .values({ memberId: id, data })
    .onConflictDoUpdate({ target: avatars.memberId, set: { data } });
  const version = createHash("sha256")
    .update(encoded)
    .digest("hex")
    .slice(0, 16);
  await db
    .update(user)
    .set({ image: `/api/avatars/${id}?v=${version}` })
    .where(eq(user.id, id));
}
