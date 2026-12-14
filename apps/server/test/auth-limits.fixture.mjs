import assert from "node:assert/strict";
import { request } from "node:http";

function post(origin, name, body, headers) {
  const url = new URL(`/api/commands/${name}`, origin);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode, value: JSON.parse(text) }),
        );
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}
const code = (r) => r.value.error?.code;

// A request whose host is not loopback must give the setup code, and wrong
// codes are limited like sign-in failures.
export async function exerciseSetupCodeLimit(origin, setup) {
  const remote = { host: "workspace.example.test" };
  for (let i = 0; i < 10; i++)
    assert.equal(
      code(
        await post(
          origin,
          "setup.createOwner",
          { ...setup, setupCode: "WRONG000" },
          remote,
        ),
      ),
      "invalid_setup_code",
    );
  assert.equal(
    code(
      await post(
        origin,
        "setup.createOwner",
        { ...setup, setupCode: "WRONG000" },
        remote,
      ),
    ),
    "rate_limited",
  );
}

// Behind the configured proxy every request comes from loopback. The client
// address is the last X-Forwarded-For value, and accounts are limited too.
export async function exerciseSignInLimits(origin, login) {
  const signIn = (email, password, client) =>
    post(
      origin,
      "auth.signIn",
      { email, password },
      {
        "x-forwarded-for": `198.51.100.250, ${client}`,
      },
    );
  for (let i = 0; i < 10; i++)
    assert.equal(
      code(
        await signIn(
          `nobody${i}@example.test`,
          "wrong-password",
          "203.0.113.10",
        ),
      ),
      "invalid_credentials",
    );
  assert.equal(
    code(
      await signIn(
        "nobody-more@example.test",
        "wrong-password",
        "203.0.113.10",
      ),
    ),
    "rate_limited",
  );
  const owner = await signIn(login.email, login.password, "203.0.113.11");
  assert.equal(owner.status, 200, JSON.stringify(owner.value));
  for (let i = 0; i < 10; i++)
    assert.equal(
      code(
        await signIn(
          "target@example.test",
          "wrong-password",
          `203.0.113.${20 + i}`,
        ),
      ),
      "invalid_credentials",
    );
  assert.equal(
    code(await signIn("target@example.test", "wrong-password", "203.0.113.40")),
    "rate_limited",
  );
}
