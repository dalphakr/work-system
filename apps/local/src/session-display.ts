import { RunDisplayLimits } from "@work-system/protocol/agent-runs";
import { sessionRequestDisplay } from "@work-system/protocol/session-requests";
import { z } from "zod";
import type { Fields } from "./codex.ts";
import { containsSecretName } from "./secret-names.ts";

const object = (v: unknown) =>
  z.record(z.string(), z.unknown()).safeParse(v).data ?? {};
// Forms hide any field whose name merely mentions a credential, plus the shared names.
const sensitive =
  /password|passphrase|credential|secret|token|authorization|api.?key|private.?key|verification.?code|one.?time.?code|^otp$/i;
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export function sessionDisplay(p: Fields, publicAnswers?: Fields) {
  const limits = new RunDisplayLimits();
  const bounded = (v: string) => limits.text(v, 4000, "text");
  const schema = object(p.requestedSchema),
    required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields = Object.entries(object(schema.properties))
    .slice(0, 128)
    .flatMap(([id, v]) => {
      if (!id.length || id.length > 256) return [];
      const f = object(v),
        secret =
          sensitive.test(id) ||
          containsSecretName(id) ||
          f.format === "password" ||
          f.isSecret === true;
      const variants = Array.isArray(f.enum)
        ? f.enum
        : Array.isArray(f.oneOf)
          ? f.oneOf.map((x) => object(x).title ?? object(x).const)
          : [];
      return [
        {
          id,
          required: required.has(id),
          secret,
          ...(typeof f.title === "string" ? { label: bounded(f.title) } : {}),
          ...(typeof f.description === "string"
            ? { description: bounded(f.description) }
            : {}),
          ...(typeof f.type === "string" ? { type: f.type.slice(0, 256) } : {}),
          ...(!secret && variants.length
            ? {
                options: variants
                  .slice(0, 128)
                  .filter((x) => scalar.safeParse(x).success)
                  .map((x) => bounded(String(x))),
              }
            : {}),
        },
      ];
    });
  const answers =
    publicAnswers &&
    Object.fromEntries(
      fields.flatMap((f) => {
        if (f.secret || !Object.hasOwn(publicAnswers, f.id)) return [];
        const v = z
          .union([scalar, z.array(scalar).max(128)])
          .safeParse(publicAnswers[f.id]);
        if (!v.success) return [];
        const clean = (s: z.infer<typeof scalar>) =>
          typeof s === "string" ? bounded(s) : s;
        return [
          [f.id, Array.isArray(v.data) ? v.data.map(clean) : clean(v.data)],
        ];
      }),
    );
  let origin: string | undefined;
  if (p.mode === "url" && typeof p.url === "string") {
    const url = new URL(p.url);
    if (!["https:", "http:"].includes(url.protocol))
      throw Error("Invalid link origin");
    origin = url.origin;
  }
  return sessionRequestDisplay.parse({
    serverName: p.serverName,
    mode: p.mode,
    message: bounded(
      p.mode === "openai/userVerification"
        ? // The first line is always the one-line title, possibly empty, and the
          // description follows it (04 5-8).
          [
            typeof p.title === "string"
              ? p.title.replace(/\s*\n\s*/g, " ")
              : "",
            ...(typeof p.description === "string" && p.description
              ? [p.description]
              : []),
          ].join("\n")
        : typeof p.message === "string"
          ? p.message
          : "",
    ),
    ...(origin ? { origin } : {}),
    ...(fields.length ? { fields } : {}),
    ...(answers && Object.keys(answers).length ? { answers } : {}),
  });
}
