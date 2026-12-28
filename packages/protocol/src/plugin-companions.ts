import { z } from "zod";

// These are data formats, not plugin identities. A handler registration alone
// must never authorize a second file, a script, or a configuration file.
const images = new Set(
  "jpg jpeg png tif tiff webp gif bmp psd psb jxl dng cr2 cr3 crw nef nrw arw sr2 srf raf orf rw2 rwl raw pef srw iiq mrw x3f kdc mos erf 3fr fff mef".split(
    " ",
  ),
);
export const isCompanionImage = (extension: string) => images.has(extension);
export const sidecarFor = z
  .array(z.string().refine(isCompanionImage))
  .min(1)
  .max(images.size)
  .refine((types) => new Set(types).size === types.length);

type Declaration = {
  kind: "file" | "folder";
  extension: string;
  sidecarFor?: string[];
};

export function companionSources(types: readonly Declaration[]) {
  const declarations = types.filter((type) => type.sidecarFor);
  const [sidecar] = declarations;
  if (
    declarations.length !== 1 ||
    sidecar?.extension !== "xmp" ||
    sidecar.kind !== "file" ||
    !sidecar.sidecarFor
  )
    return;
  for (const extension of ["xmp", ...sidecar.sidecarFor]) {
    const entries = types.filter((type) => type.extension === extension);
    if (entries.length !== 1 || entries[0]?.kind !== "file") return;
  }
  return sidecar.sidecarFor;
}

export const companionGrant = z.strictObject({
  sidecarFor,
  repository: z.string().min(1),
});
const uri = z.string().startsWith("ws-file://").max(32768);
const etag = z.hash("sha256");
const resource = z.strictObject({ uri, etag });
export const companionRequest = z.strictObject({ uri });
export const companionWrite = companionRequest.extend({
  token: etag,
  ifMatch: etag.nullable(),
  blob: z
    .string()
    .min(1)
    .max(4 * Math.ceil(1024 ** 2 / 3)),
});
export const companionResult = z.strictObject({
  primary: resource.nullable(),
  sidecar: resource.extend({ etag: etag.nullable() }),
  guarded: z.boolean(),
  token: etag,
  writable: z.boolean(),
});
export const companionAck = resource;
