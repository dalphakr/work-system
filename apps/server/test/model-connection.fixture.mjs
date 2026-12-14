import { encrypt } from "../src/modules/account/model-provider.ts";
import { authSecret } from "../src/secret-key.ts";

// A model listed by the real client needs the same envelope as a registered
// local endpoint, even when no provider request is part of the test.
export async function fixtureConnection(dir) {
  return {
    method: "local_llm",
    baseUrl: "",
    secret: encrypt(
      JSON.stringify({ baseUrl: "http://localhost", apiKey: "" }),
      await authSecret(dir),
    ),
    keyLast4: "",
  };
}
