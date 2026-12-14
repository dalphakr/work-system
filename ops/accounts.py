"""Provision the two test accounts through the production HTTP contract."""
import http.cookiejar
import json
import os
import secrets
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from service import ROOT, lock, read, save


def session():
    return build_opener(ProxyHandler({}), HTTPCookieProcessor(http.cookiejar.CookieJar()))


def command(client, name, body=None):
    origin = "http://127.0.0.1:" + str(read(ROOT / "config.json")["port"])
    req = Request(origin + "/api/commands/" + name, data=json.dumps(body or {}).encode(),
                  headers={"Content-Type": "application/json", "Origin": origin}, method="POST")
    try:
        with client.open(req, timeout=12) as response:
            return json.load(response)
    except HTTPError as err:
        code = json.load(err).get("error", {}).get("code")
        raise RuntimeError(f"{name}: {code or err.code}") from None


def provision():
    path = ROOT / "owner-access.json"
    accounts = read(path)
    owner, member = session(), session()
    info = command(owner, "server.getInfo")
    if not accounts:
        if not info["setupRequired"]:
            raise RuntimeError("Already configured. Sign in using the existing owner account.")
        accounts = {role: {"email": role + "@work-system.test", "password": secrets.token_urlsafe(32)}
                    for role in ("owner", "member")}
        save(path, accounts)
    if info["setupRequired"]:
        command(owner, "setup.createOwner", dict(accounts["owner"], name="Owner", workspaceName="Work System"))
    command(owner, "auth.signIn", accounts["owner"])
    assert command(owner, "me.get")["member"]["role"] == "owner"
    if command(owner, "server.getInfo")["workspaceModelRequired"]:
        print("Owner login verified. Invitation awaits the workspace model.")
        return
    members = command(owner, "member.list")
    if not any(m["email"] == accounts["member"]["email"] for m in members["members"]):
        invite = command(owner, "invitation.create", {"email": accounts["member"]["email"], "role": "member"})
        token = urlsplit(invite["link"]).path.split("/")[-1]
        command(member, "invitation.accept", {"token": token, "name": "Member", "password": accounts["member"]["password"]})
    command(member, "auth.signIn", accounts["member"])
    assert command(member, "me.get")["member"]["role"] == "member"
    print("Owner and invited member logins verified.")


if __name__ == "__main__":
    os.umask(0o077)
    with lock("accounts"):
        provision()
