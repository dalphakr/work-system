#!/usr/bin/env python3
"""Work System CLI for Cloud Agents.

  work-system connect <server> <code>   Connect with a one-time code
  work-system mentions                  List mentions waiting for a reply
  work-system context <request_id>      Read the discussion of a mention
  work-system reply <request_id> [--parent <thread_id>] < reply.md
                                        Reply. Retrying never posts twice.

Output is JSON on stdout. Errors are JSON on stderr with exit status 1.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

CONFIG = os.path.join(os.path.expanduser("~"), ".work-system", "agent.json")


def fail(code, message):
    json.dump({"error": {"code": code, "message": message}}, sys.stderr)
    sys.stderr.write("\n")
    sys.exit(1)


def call(server, name, body, token=None, attempts=1):
    data = json.dumps(body).encode()
    headers = {"content-type": "application/json"}
    if token:
        headers["authorization"] = "Bearer " + token
    for attempt in range(attempts):
        request = urllib.request.Request(
            server.rstrip("/") + "/api/commands/" + name,
            data=data,
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            try:
                detail = json.load(error).get("error", {})
            except ValueError:
                detail = {}
            if error.code >= 500 and attempt + 1 < attempts:
                time.sleep(2 ** attempt)
                continue
            fail(detail.get("code", "http_" + str(error.code)),
                 detail.get("message", error.reason))
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt + 1 < attempts:
                time.sleep(2 ** attempt)
                continue
            fail("network_error", str(error))


def saved():
    try:
        with open(CONFIG) as file:
            return json.load(file)
    except FileNotFoundError:
        fail("not_connected", "Run: work-system connect <server> <code>")


def main(args):
    if not args or args[0] in ("-h", "--help", "help"):
        print(__doc__.strip())
        return
    command, rest = args[0], args[1:]
    if command == "connect" and len(rest) == 2:
        server, code = rest
        result = call(server, "cloudAgent.connect", {"code": code})
        os.makedirs(os.path.dirname(CONFIG), mode=0o700, exist_ok=True)
        descriptor = os.open(CONFIG, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w") as file:
            json.dump({"server": server.rstrip("/"),
                       "credential": result["credential"]}, file)
        result.pop("credential")
        json.dump(result, sys.stdout)
    elif command == "mentions" and not rest:
        config = saved()
        json.dump(call(config["server"], "cloudAgent.listMentions", {},
                       config["credential"], attempts=3), sys.stdout)
    elif command == "context" and len(rest) == 1:
        config = saved()
        json.dump(call(config["server"], "cloudAgent.getMentionContext",
                       {"requestId": rest[0]}, config["credential"],
                       attempts=3), sys.stdout)
    elif command == "reply" and len(rest) in (1, 3) and (
            len(rest) == 1 or rest[1] == "--parent"):
        config = saved()
        body = sys.stdin.read().strip()
        if not body:
            fail("invalid_input", "Write the reply on standard input.")
        payload = {"requestId": rest[0], "body": body}
        if len(rest) == 3:
            payload["parentThreadId"] = rest[2]
        # The request ID makes the reply idempotent, so a lost response is retried.
        json.dump(call(config["server"], "thread.replyToAgentMention", payload,
                       config["credential"], attempts=3), sys.stdout)
    else:
        fail("invalid_input", "Unknown command. Run: work-system --help")
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1:])
