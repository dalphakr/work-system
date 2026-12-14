// Names of fields whose values are credentials. Run journals and session forms share this list.
const secretNames = new Set([
  "password",
  "passphrase",
  "credential",
  "credentials",
  "secret",
  "clientsecret",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authorization",
  "cookie",
  "setcookie",
  "apikey",
  "privatekey",
  "signature",
  "verificationcode",
  "onetimecode",
  "otp",
]);

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

// The whole name is a credential, such as accessToken or client_secret.
// Protocol keys like tokenUsage or inputTokens stay visible.
export const isSecretKey = (name: string) =>
  secretNames.has(words(name).join(""));

// A credential name appears as consecutive words, such as confirm_password or apiKeyValue.
export function containsSecretName(name: string) {
  const parts = words(name);
  return parts.some((_, start) =>
    parts.some(
      (_, end) =>
        end >= start && secretNames.has(parts.slice(start, end + 1).join("")),
    ),
  );
}
