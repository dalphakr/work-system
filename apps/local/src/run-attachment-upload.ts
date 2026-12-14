import { z } from "zod";
import { attachmentName } from "./agent-attachments.ts";

// 04 9-11: the runtime answers attachment_upload in place of the server's
// chunked attachment.upload, so the Agent gives a path on this device.
export const attachmentUploadName = "attachment_upload";
export const attachmentUploadInput = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe(
      "Path of the file on this device. A relative path starts at your work folder.",
    ),
  name: attachmentName
    .optional()
    .describe(
      "File name shown on the attachment. Defaults to the file's name.",
    ),
});
export const attachmentUploadTool = {
  name: attachmentUploadName,
  description:
    "Uploads a file on this device as an attachment for your reply or a Private post and returns its attachment:// address and the markdown to put in the post. Nobody sees the file until a post includes it. A file outside your work folder and the attachment folder asks the owner first. Without a Work System connection the address comes back now and the file uploads with the post that includes it.",
  inputSchema: z.toJSONSchema(attachmentUploadInput, { io: "input" }),
  annotations: { readOnlyHint: false, idempotentHint: false },
};
// The markdown 01 T-60 shows inline for images and as a file chip otherwise.
export function attachmentMarkdown(file: {
  id: string;
  name: string;
  preview?: string | null;
}) {
  const link = `[${file.name}](attachment://${file.id})`;
  return file.preview ? `!${link}` : link;
}
