import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { members } from "@work-system/db/schema/account";
import { auth } from "../src/modules/account/auth.ts";
export async function signup(host, name, workspaceId, secret) {
  const email = name + "@example.test";
  const state = {
    origin: "http://127.0.0.1:3210",
    address: "127.0.0.1",
    headers: new Headers(),
    responseHeaders: new Headers(),
    secret,
    setupCode: "",
  };
  const password = randomBytes(20).toString("hex");
  const result = await host.db.transaction(async (db) =>
    auth(db, state).api.signUpEmail({
      headers: state.headers,
      body: { email, name, password },
      returnHeaders: true,
    }),
  );
  const cookie = result.headers
    .getSetCookie()
    .find((c) => c.includes("session_token="));
  assert.ok(cookie);
  state.headers.set("cookie", cookie.split(";")[0]);
  const id = result.response.user.id;
  await host.db.insert(members).values({ id, workspaceId, role: "admin" });
  async function signInAgain(origin) {
    const reply = await fetch(origin + "/api/commands/auth.signIn", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(reply.status, 200);
    const cookie = reply.headers
      .getSetCookie()
      .find((c) => c.includes("session_token="))
      ?.split(";")[0];
    assert.ok(cookie);
    assert.notEqual(cookie, state.headers.get("cookie"));
    return { id, state: { ...state, headers: new Headers({ cookie }) } };
  }
  return {
    id,
    state,
    signInAgain,
    signInDesktop: (host) => host.login("auth.signIn", { email, password }),
  };
}
