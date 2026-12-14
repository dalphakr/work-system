import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
} from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export function loadServerIdentity(data: string) {
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const path = join(data, "address-identity.pem");
  function read() {
    return createPrivateKey(readFileSync(path));
  }
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = read();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
    const temporary = path + "." + randomUUID();
    const generated = generateKeyPairSync("ed25519").privateKey;
    writeFileSync(
      temporary,
      generated.export({ type: "pkcs8", format: "pem" }),
      { flag: "wx", mode: 0o600 },
    );
    try {
      linkSync(temporary, path);
    } catch (linkError) {
      if (
        !(
          linkError instanceof Error &&
          "code" in linkError &&
          linkError.code === "EEXIST"
        )
      )
        throw linkError;
    } finally {
      rmSync(temporary);
    }
    key = read();
  }
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("Invalid server address identity.");
  const publicKey = createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .toString("base64url");
  return {
    identity: { algorithm: "Ed25519", publicKey },
    proof(origin: string, nonce: string) {
      const bytes = Buffer.from(nonce, "base64url");
      if (bytes.length !== 32 || bytes.toString("base64url") !== nonce)
        return null;
      const signature = sign(
        null,
        Buffer.from(`work-system/address/v1\n${origin}\n${nonce}`),
        key,
      ).toString("base64url");
      return { origin, nonce, signature };
    },
  };
}
