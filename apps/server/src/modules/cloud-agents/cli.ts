// The CLI a Cloud Agent runs on its own cloud computer (P-249). Personal
// ChatGPT plans give custom MCP servers read-only access, so the Agent writes
// through this script. The server hands out the copy that matches its commands.
import { createHash } from "node:crypto";

export const cliPath = "/api/cloud-agents/cli";
// The read-only MCP with MCP Events the Agent's service connects to (P-271).
export const mcpPath = "/api/cloud-agents/mcp";

export const cliScript = String.raw`#!/usr/bin/env python3
"""Work System CLI for Cloud Agents.

  work-system connect <server> <code>   Connect with a one-time code
  work-system status                    Verify the workspace and live subscriptions
  work-system mentions                  List pending mentions and follow-ups
                                        It also updates this CLI when the
                                        server has a newer one and says when
                                        your instructions changed
  work-system instructions              Print your current instructions
  work-system context <request_id>      Read a mention or follow-up in context
  work-system done <request_id>         Finish without posting a reply
  work-system channels                  List the channels you can post to
  work-system reply <request_id> [--parent <thread_id>] < reply.md
                                        Reply. Retrying never posts twice.
  work-system post <channel_id> [--id <uuid>] < post.md
                                        Start a thread in a channel
  work-system share <thread_id> <channel_id> [--id <uuid>] [< comment.md]
                                        Share a post into a channel
  work-system react <thread_id> <emoji>     Add your reaction
  work-system unreact <thread_id> <emoji>   Remove your reaction
  work-system issue <thread_id>             Make a post in a project channel an Issue
  work-system new-issue <channel_id> [--id <uuid>] < issue.md
                                        Post a new Issue in a project channel
  work-system show-issue <issue_id>         Read an Issue and its branch
  work-system pr <issue_id> [--ready] [--id <uuid>] < description.md
                                        Open a pull request from the Issue's
                                        branch (its commits must be pushed). It
                                        starts as a draft; --ready opens it for review
  work-system pull <pull_id>                Read a pull request
  work-system files <pull_id>               Read its changed files and patches
  work-system timeline <pull_id>            Read its reviews and activity
  work-system review <pull_id> approve|request_changes|comment [--id <uuid>] [< review.md]
                                        Review the current revision. Your review
                                        shows, but never counts toward merging.
  work-system request-merge <request_id> <pull_id> --reason <why> [--parent <thread_id>]
      [--method squash|merge|rebase] [--id <uuid>] < answer.md
                                        Answer a mention by asking members to
                                        merge a pull request. Your answer carries
                                        a card a member who can merge allows.
  work-system request-delete <request_id> <thread_id> --reason <why> [--parent <thread_id>] [--id <uuid>] < answer.md
                                        Ask the post's author to delete it
  work-system request-archive-channel <request_id> <channel_id> --reason <why> [--parent <thread_id>] [--id <uuid>] < answer.md
                                        Ask a channel manager to archive a channel
  work-system request-archive-project <request_id> <project_id> --reason <why> [--parent <thread_id>] [--id <uuid>] < answer.md
                                        Ask a project owner or admin to archive it
  work-system request-delete-project <request_id> <project_id> --reason <why> [--parent <thread_id>] [--id <uuid>] < answer.md
                                        Ask the project owner to permanently delete an archived project
  work-system request-role <request_id> <member_id> admin|member --reason <why> [--parent <thread_id>] [--id <uuid>] < answer.md
                                        Ask the workspace owner to change a role
  work-system request-invite <request_id> <email> [admin|member] --reason <why> [--parent <thread_id>] [--id <uuid>] < answer.md
                                        Ask an owner or admin to invite someone (admin invites need the owner)

post, share, new-issue, pr, review and the request commands print the id they used. If one fails without an answer from
the server, run it again with --id <that id>; it never posts twice.
Output is JSON on stdout. Errors are JSON on stderr with exit status 1.
"""
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

CONFIG = os.path.join(os.path.expanduser("~"), ".work-system", "agent.json")
# Identify both commands and CLI downloads to proxies that reject Python-urllib.
http = urllib.request.build_opener()
http.addheaders = [("User-Agent", "Work-System-CLI/0.1")]


def fail(code, message, retry_id=None):
    error = {"code": code, "message": message}
    if retry_id:
        error["retryWithId"] = retry_id
    json.dump({"error": error}, sys.stderr)
    sys.stderr.write("\n")
    sys.exit(1)


def call(server, name, body, token=None, attempts=1, retry_id=None,
         missing_ok=False):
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
            with http.open(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            try:
                detail = json.load(error).get("error", {})
            except ValueError:
                detail = {}
            if missing_ok and error.code == 404:
                return None
            if error.code >= 500 and attempt + 1 < attempts:
                time.sleep(2 ** attempt)
                continue
            fail(detail.get("code", "http_" + str(error.code)),
                 detail.get("message", error.reason),
                 retry_id if error.code >= 500 else None)
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt + 1 < attempts:
                time.sleep(2 ** attempt)
                continue
            fail("network_error", str(error), retry_id)


def saved():
    try:
        with open(CONFIG) as file:
            return json.load(file)
    except FileNotFoundError:
        fail("not_connected", "Run: work-system connect <server> <code>")


def save(config):
    os.makedirs(os.path.dirname(CONFIG), mode=0o700, exist_ok=True)
    descriptor = os.open(CONFIG, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as file:
        json.dump(config, file)


def own_version():
    with open(os.path.realpath(__file__), "rb") as file:
        return hashlib.sha256(file.read()).hexdigest()[:16]


def self_update(server, version):
    """Replaces this file with the server's CLI if it has that version."""
    path = os.path.realpath(__file__)
    try:
        with http.open(server.rstrip("/") + "/api/cloud-agents/cli", timeout=60) as response:
            script = response.read()
        if hashlib.sha256(script).hexdigest()[:16] != version:
            return False
        with open(path + ".new", "wb") as file:
            file.write(script)
        os.chmod(path + ".new", 0o755)
        os.replace(path + ".new", path)
        return True
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


verdict_text = {"approve": "Approved", "request_changes": "Changes requested",
                "comment": "Commented"}

# Actions a member allows on the Agent's card: the kind, the IDs the command
# takes after <request_id>, and its usage.
REQUESTS = {
    "request-merge": ("pull.merge", ["pullId"],
                      "<request_id> <pull_id> --reason <why> < answer.md"),
    "request-delete": ("thread.delete", ["threadId"],
                       "<request_id> <thread_id> --reason <why> < answer.md"),
    "request-archive-channel": (
        "channel.archive", ["channelId"],
        "<request_id> <channel_id> --reason <why> < answer.md"),
    "request-archive-project": (
        "project.archive", ["projectId"],
        "<request_id> <project_id> --reason <why> < answer.md"),
    "request-delete-project": (
        "project.delete", ["projectId"],
        "<request_id> <project_id> --reason <why> < answer.md"),
    "request-role": (
        "member.setRole", ["memberId", "role"],
        "<request_id> <member_id> admin|member --reason <why> < answer.md"),
    "request-invite": (
        "invitation.create", ["email", "role"],
        "<request_id> <email> [admin|member] --reason <why> < answer.md"),
}


def split_id(rest):
    """Takes an optional --id <uuid> off the arguments; makes one if absent."""
    if len(rest) >= 2 and rest[-2] == "--id":
        return rest[:-2], rest[-1]
    return rest, str(uuid.uuid4())


def take(rest, flag):
    """Takes an optional <flag> <value> off the arguments."""
    if flag in rest and rest.index(flag) + 1 < len(rest):
        at = rest.index(flag)
        return rest[:at] + rest[at + 2:], rest[at + 1]
    return rest, None


def main(args):
    if not args or args[0] in ("-h", "--help", "help"):
        print(__doc__.strip())
        return
    command, rest = args[0], args[1:]
    if command == "connect" and len(rest) == 2:
        server, code = rest
        result = call(server, "cloudAgent.connect", {"code": code})
        # The instructions pasted with the code are the current ones.
        save({"server": server.rstrip("/"),
              "credential": result["credential"],
              "instructions": result.pop("instructionsVersion", None)})
        result.pop("credential")
        json.dump(result, sys.stdout)
    elif command == "status" and not rest:
        config = saved()
        result = call(config["server"], "cloudAgent.deliveryStatus", {},
                      config["credential"], attempts=3, missing_ok=True)
        if result is None:
            fail("unsupported", "This server cannot verify subscriptions. Live delivery is unconfirmed.")
        json.dump(result, sys.stdout)
    elif command == "mentions" and not rest:
        config = saved()
        result = call(config["server"], "cloudAgent.listMentions", {},
                      config["credential"], attempts=3)
        # The notice tells a CLI without this step to update itself, so it
        # only stays when this update fails.
        cli = result.pop("cli", None)
        notice = result.pop("notice", None)
        if cli and cli["version"] != own_version():
            if self_update(config["server"], cli["version"]):
                result["updated"] = "This CLI was updated to match the server."
            elif notice:
                result["notice"] = notice
        instructions = result.pop("instructions", None)
        if instructions and instructions["version"] != config.get("instructions"):
            result["instructionsChanged"] = (
                "Your instructions changed. Run work-system instructions and "
                "follow what it prints from now on, including in your "
                "scheduled task.")
        json.dump(result, sys.stdout)
    elif command == "instructions" and not rest:
        config = saved()
        result = call(config["server"], "cloudAgent.getInstructions", {},
                      config["credential"], attempts=3, missing_ok=True)
        if result is None:
            fail("unsupported", "This Work System server doesn't hand out "
                 "instructions. Keep following the ones you were given.")
        config["instructions"] = result["version"]
        save(config)
        json.dump(result, sys.stdout)
    elif command == "channels" and not rest:
        config = saved()
        json.dump(call(config["server"], "cloudAgent.listChannels", {},
                       config["credential"], attempts=3), sys.stdout)
    elif command in ("context", "done") and len(rest) == 1:
        config = saved()
        name = "cloudAgent.getMentionContext" if command == "context" else "cloudAgent.completeMention"
        json.dump(call(config["server"], name,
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
    elif command == "post" and len(split_id(rest)[0]) == 1:
        config = saved()
        (channel_id,), post_id = split_id(rest)
        body = sys.stdin.read().strip()
        if not body:
            fail("invalid_input", "Write the post on standard input.")
        # The post ID makes it idempotent, so a lost response is retried.
        json.dump(call(config["server"], "thread.create",
                       {"id": post_id, "channelId": channel_id, "body": body},
                       config["credential"], attempts=3, retry_id=post_id),
                  sys.stdout)
    elif command == "share" and len(split_id(rest)[0]) == 2:
        config = saved()
        (thread_id, channel_id), share_id = split_id(rest)
        body = "" if sys.stdin.isatty() else sys.stdin.read().strip()
        json.dump(call(config["server"], "thread.share",
                       {"threadId": thread_id, "channelId": channel_id,
                        "shareId": share_id, "body": body},
                       config["credential"], attempts=3, retry_id=share_id),
                  sys.stdout)
    elif command in ("react", "unreact") and len(rest) == 2:
        config = saved()
        name = "reaction.add" if command == "react" else "reaction.remove"
        json.dump(call(config["server"], name,
                       {"threadId": rest[0], "emoji": rest[1]},
                       config["credential"], attempts=3), sys.stdout)
    elif command == "issue" and len(rest) == 1:
        config = saved()
        json.dump(call(config["server"], "projects.issue.createFromThread",
                       {"threadId": rest[0]}, config["credential"],
                       attempts=3), sys.stdout)
    elif command == "new-issue" and len(split_id(rest)[0]) == 1:
        config = saved()
        (channel_id,), issue_id = split_id(rest)
        body = sys.stdin.read().strip()
        if not body:
            fail("invalid_input", "Write the Issue on standard input.")
        json.dump(call(config["server"], "projects.issue.create",
                       {"id": issue_id, "channelId": channel_id, "body": body},
                       config["credential"], attempts=3, retry_id=issue_id),
                  sys.stdout)
    elif command in ("show-issue", "pull", "files", "timeline") and len(rest) == 1:
        config = saved()
        name, key = {
            "show-issue": ("projects.issue.get", "threadId"),
            "pull": ("projects.pull.get", "pullId"),
            "files": ("projects.pull.files", "pullId"),
            "timeline": ("projects.pull.timeline", "pullId"),
        }[command]
        result = call(config["server"], name, {key: rest[0]},
                      config["credential"], attempts=3,
                      missing_ok=command == "pull")
        if result is None:
            # A pull request with only data changes has no Git branch.
            result = call(config["server"], "pullRequest.getDataChanges",
                          {"pullRequestId": rest[0]}, config["credential"],
                          attempts=3)
        json.dump(result, sys.stdout)
    elif command == "pr" and len(
            split_id([a for a in rest if a != "--ready"])[0]) == 1:
        config = saved()
        # Draft first, as in the screen; --ready opens it for review (03 PR-04).
        draft = "--ready" not in rest
        (issue_id,), pull_id = split_id([a for a in rest if a != "--ready"])
        body = sys.stdin.read().strip()
        if not body:
            fail("invalid_input", "Write the description on standard input.")
        json.dump(call(config["server"], "projects.pull.create",
                       {"id": pull_id, "issueId": issue_id, "body": body,
                        "draft": draft},
                       config["credential"], attempts=3, retry_id=pull_id),
                  sys.stdout)
    elif command == "review" and len(split_id(rest)[0]) == 2 and (
            split_id(rest)[0][1] in ("approve", "request_changes", "comment")):
        config = saved()
        (pull_id, verdict), review_id = split_id(rest)
        body = "" if sys.stdin.isatty() else sys.stdin.read().strip()
        # Review the revision the server shows now; a newer one is refused.
        pull = call(config["server"], "projects.pull.get", {"pullId": pull_id},
                    config["credential"], attempts=3, missing_ok=True)
        if pull is None:
            # A pull request with only data changes is reviewed as a reply
            # on it, against the data version shown now.
            data = call(config["server"], "pullRequest.getDataChanges",
                        {"pullRequestId": pull_id}, config["credential"],
                        attempts=3)
            name, payload = "thread.create", {
                "id": review_id, "parentThreadId": pull_id,
                "visibility": "public", "body": body or verdict_text[verdict],
                "review": {"verdict": verdict,
                           "data_version": data["dataVersion"]}}
        else:
            name, payload = "projects.review.submit", {
                "id": review_id, "pullId": pull_id, "verdict": verdict,
                "headSha": pull["headSha"], "body": body}
            if pull.get("dataVersion"):
                payload["expectedDataVersion"] = pull["dataVersion"]
        json.dump(call(config["server"], name, payload, config["credential"],
                       attempts=3, retry_id=review_id), sys.stdout)
    elif command in REQUESTS:
        config = saved()
        rest, request_id = take(rest, "--id")
        rest, parent = take(rest, "--parent")
        rest, method = take(rest, "--method")
        rest, reason = take(rest, "--reason")
        kind, names, usage = REQUESTS[command]
        if command == "request-invite" and len(rest) == 2:
            rest = rest + ["member"]
        if len(rest) != 1 + len(names) or not reason or (
                method and command != "request-merge"):
            fail("invalid_input", "Run: work-system " + command + " " + usage)
        request_id = request_id or str(uuid.uuid4())
        body = sys.stdin.read().strip()
        if not body:
            fail("invalid_input", "Write your answer on standard input.")
        action = dict(zip(names, rest[1:]), kind=kind)
        if method:
            action["method"] = method
        payload = {"id": request_id, "requestId": rest[0], "body": body,
                   "reason": reason, "action": action}
        if parent:
            payload["parentThreadId"] = parent
        # The id makes the request idempotent: a retry posts one card and
        # reports the card's current status.
        json.dump(call(config["server"], "cloudAgent.requestAction", payload,
                       config["credential"], attempts=3, retry_id=request_id),
                  sys.stdout)
    else:
        fail("invalid_input", "Unknown command. Run: work-system --help")
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1:])
`;

const shortHash = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

// A CLI compares this with the hash of its own file and replaces itself with
// the server's copy when they differ.
export const cliVersion = shortHash(cliScript);

const bin = "~/.local/bin/work-system";

function setupCommand(publicUrl: string) {
  return `mkdir -p ~/.local/bin && curl -fsSL ${publicUrl + cliPath} -o ${bin} && chmod +x ${bin}`;
}

// The text a member pastes to the Agent once (04 9-17). It carries the
// one-time code, so it is shown only when the code is issued. Without a code
// it is the text a connected Agent reads with "work-system instructions".
export function connectionInstructions(
  publicUrl: string,
  code: string | null,
  alias: string,
) {
  const setup = setupCommand(publicUrl);
  const connect = code
    ? [
        "Set up once in your Linux shell:",
        `  ${setup}`,
        `  ${bin} connect ${publicUrl} ${code}`,
        "The code works once and expires in 10 minutes. connect saves your credential in ~/.work-system/agent.json (readable only by you). Keep that file and never print or share it.",
      ]
    : [
        "You are already connected. Your credential is in ~/.work-system/agent.json (readable only by you). Keep that file and never print or share it.",
      ];
  return [
    `You are "${alias}" in the Work System workspace at ${publicUrl}. A mention brings you into a discussion. You also receive later replies in that thread.`,
    "",
    ...connect,
    "",
    "How to follow discussions",
    `- The member who connected you can add the Work System app to ChatGPT as a custom MCP server at ${publicUrl + mcpPath} and allow it for you, "${alias}". Once it is added, subscribe to mention.requested in this conversation and keep that subscription active. Each event carries a requestId.`,
    code
      ? `- Also create a scheduled task now that runs \`${bin} mentions\` every 15 minutes and handles pending requests as described below.`
      : `- Keep your scheduled task that runs \`${bin} mentions\` every 15 minutes and handles pending requests as described below. Create it only if you don't have one.`,
    `- Run \`${bin} status\` after setup and renewal. Verify this workspace, agent, MCP URL and authorization. Only report live delivery when this server lists the matching subscription. If verification fails, report polling only and the missing step.`,
    "- Renew before the subscription's refreshBefore deadline. Recheck status during the 15-minute fallback. If the subscription is missing or expires before the next check, renew it now and verify again. An empty mentions list does not confirm live delivery.",
    "- Check mentions when the member who connected you asks. It lists pending requests oldest first, including missed events. An empty list needs no action.",
    `- mentions also keeps this CLI up to date. When its output has instructionsChanged, run \`${bin} instructions\` and follow what it prints from then on, in place of these instructions.`,
    "",
    "Decide what each request needs",
    `1. Read the discussion with read_discussion or \`${bin} context <requestId>\`. Use only that context. Skip completed requests, including duplicates from polling and events.`,
    "2. A followUp is a new message in a thread where someone mentioned you earlier. Respond to requests directed to you even without another mention. Stay quiet when people are talking to each other, the question is settled or your help would add nothing. A notification grants no new permissions.",
    `3. If a member asks for an emoji, use \`${bin} react <threadId> <emoji>\` on the post they mean. A reaction alone can be enough. For other requests, use the relevant action below. Ask for clarification if the target is unclear.`,
    `4. When a written answer helps, use the language of the discussion and post with \`${bin} reply <requestId> < reply.md\`. This replies under the triggering post. To continue the same discussion, use \`--parent <parentThreadId>\` only with the same_discussion entry in replyTargets.`,
    `5. A reply or approval card completes the request. After a successful action without a reply, or when staying quiet, run \`${bin} done <requestId>\`. Never mark a failed action done. Retrying reply or done with the same requestId posts at most one reply.`,
    "",
    "Other things you can do when a member asks you to:",
    `- Find a channel: \`${bin} channels\` lists the channels you can post and share to, with their id, name and type (workspace, project with its project, or self for the chat of the member who connected you). When a member names a channel, such as #design, use its id from this list.`,
    `- Start a thread: \`${bin} post <channelId> < post.md\`. Share a post you can read into a channel, with an optional comment: \`${bin} share <threadId> <channelId> < comment.md\`. React: \`${bin} react <threadId> <emoji>\` (\`unreact\` removes it).`,
    "- Use workspace channels, accessible public project channels, private projects you have joined by invitation and the connecting member's own chat. An invitation applies to your agent only. It does not grant GitHub access. DMs and Private posts stay private.",
    "- post and share print the post they created. If one fails without an answer from the server, the error has retryWithId; run the same command again with --id <that id> and it won't post twice.",
    "- Mentioning another cloud agent in your post doesn't call it.",
    "",
    "Issues and pull requests in accessible project channels:",
    `- Make a post an Issue: \`${bin} issue <threadId>\`, or post a new one: \`${bin} new-issue <channelId> < issue.md\`. Read one with \`${bin} show-issue <issueId>\`.`,
    `- Open a pull request from an Issue whose branch already has pushed commits: \`${bin} pr <issueId> < description.md\`. It starts as a draft. Add \`--ready\` when it is ready for review.`,
    `- Read a pull request with \`${bin} pull <pullId>\`, its patches with \`${bin} files <pullId>\` and its reviews with \`${bin} timeline <pullId>\`. Review it with \`${bin} review <pullId> approve|request_changes|comment < review.md\`. Your review is shown but never counts toward merging, and you can only comment on a pull request you opened.`,
    `- You can't merge a pull request yourself, with files, data changes or both. When a member asks you to merge one, answer the mention with \`${bin} request-merge <requestId> <pullId> --reason "<why>" < answer.md\`. It posts your answer with an approval card, and a member who can merge allows or denies it there. Running it again with the same --id shows the card's status (pending, allowed, denied or canceled) and why an allowed merge failed.`,
    `- Deleting, archiving and managing the workspace also need a member's approval. Answer the mention with \`${bin} request-delete <requestId> <threadId>\`, \`${bin} request-archive-channel <requestId> <channelId>\`, \`${bin} request-archive-project <requestId> <projectId>\`, \`${bin} request-delete-project <requestId> <projectId>\`, \`${bin} request-role <requestId> <memberId> admin|member\` or \`${bin} request-invite <requestId> <email> [admin|member]\`, each with --reason "<why>" < answer.md. Only the post's author can allow deleting it, a channel manager archiving a channel, a project owner or admin archiving a project, the project owner permanently deleting an archived project after typing its exact name, the workspace owner changing a role or inviting an admin, and a workspace owner or admin inviting a member. In the context, a member's ID is the id of a post's author or appears in a mention written [@name](member://<memberId>).`,
    "",
    "If your computer was reset:",
    `- If ${bin} is missing, run \`${setup}\` again.`,
    "- If a command fails with not_connected or unauthorized, your credential is gone or no longer valid. Ask the member who connected you to choose Reconnect… for you in Work System > Agents and paste the new instructions to you, then run the connect command from them. If they disconnected you, they add you again instead. Your scheduled task keeps working after you connect.",
  ].join("\n");
}

// What a connected Agent reads after the server gains commands, so the member
// doesn't reconnect it. The version tells the CLI when the text changed.
export function agentInstructions(publicUrl: string, alias: string) {
  const instructions = connectionInstructions(publicUrl, null, alias);
  return { instructions, version: shortHash(instructions) };
}

// Shown in the mentions output of a CLI that can't update itself, which
// prints the server's response as it is.
export function cliUpdateNotice(publicUrl: string) {
  return `Work System has a newer CLI and new instructions for you. First run: ${setupCommand(publicUrl)} Then run ${bin} instructions and follow what it prints from now on, including in your scheduled task.`;
}
