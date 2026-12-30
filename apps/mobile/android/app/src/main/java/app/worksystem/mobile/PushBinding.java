package app.worksystem.mobile;

import java.time.ZoneId;
import java.util.ArrayDeque;
import java.util.LinkedHashMap;
import java.util.UUID;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;
import static app.worksystem.mobile.WorkspaceClient.object;

/** A binding travels with exactly one encrypted session. Never serialize the Firebase installation ID here. */
final class PushBinding {
    private static final Pattern UUID_TEXT = Pattern.compile(
            "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}");
    private static final Pattern FID = Pattern.compile("[A-Za-z0-9_-]{22}");
    final String origin, cookie, workspace, member, binding, sender;
    boolean previews, sound, enrolled;
    boolean requestedRegistration;
    private final ArrayDeque<String> pending = new ArrayDeque<>();
    // The empty value marks a suppressed, read or already tapped notification.
    // Retain opaque IDs, never message text. This also covers process restarts.
    private final LinkedHashMap<String, String> recent = new LinkedHashMap<>();

    static boolean uuid(String value) {
        return value != null && UUID_TEXT.matcher(value).matches();
    }

    static boolean validIdentity(String workspace, String member) {
        return uuid(workspace) && member != null && !member.isEmpty() && member.length() <= 256;
    }

    PushBinding(String origin, String cookie, String workspace, String member, String sender) {
        this(origin, cookie, workspace, member, sender, UUID.randomUUID().toString());
    }

    private PushBinding(String origin, String cookie, String workspace, String member,
                        String sender, String binding) {
        if (!validIdentity(workspace, member) || cookie.isEmpty() || !uuid(binding)
                || binding.charAt(14) != '4' || !sender.matches("[1-9][0-9]{0,19}")) {
            throw new IllegalArgumentException();
        }
        this.origin = WorkspaceOrigin.validate(origin, true);
        this.cookie = cookie;
        this.workspace = workspace;
        this.member = member;
        this.sender = sender;
        this.binding = binding;
    }

    boolean matches(String site, String session, String workspaceId, String memberId) {
        return origin.equals(site) && cookie.equals(session)
                && workspace.equals(workspaceId) && member.equals(memberId);
    }

    boolean accepts(String project, String nonce, String id) {
        return enrolled && sender.equals(project) && binding.equals(nonce) && uuid(id);
    }

    boolean seen(String id) { return recent.containsKey(id) || pending.contains(id); }

    void remember(String id, String tapKey) {
        recent.put(id, tapKey);
        if (recent.size() > 256) {
            // A burst of foreground traffic must not evict a live tray tap.
            String oldest = recent.keySet().iterator().next();
            for (var item : recent.entrySet()) {
                if (item.getValue().isEmpty() && !item.getKey().equals(id)) {
                    oldest = item.getKey();
                    break;
                }
            }
            recent.remove(oldest);
        }
    }

    // Resolve the one-time key only inside this installation's current
    // enrollment. Neither the binding nor a notice ID goes into the action.
    boolean tap(String project, String key) {
        if (!enrolled || !sender.equals(project) || !uuid(key)) return false;
        for (var item : recent.entrySet()) {
            if (!key.equals(item.getValue())) continue;
            item.setValue("");
            if (pending.size() >= 32) pending.removeFirst();
            pending.addLast(item.getKey());
            return true;
        }
        return false;
    }

    String next() { return pending.peekFirst(); }

    boolean acknowledge(String id) {
        if (!uuid(id) || !id.equals(next())) return false;
        pending.removeFirst();
        return true;
    }

    JSONObject session(boolean includeBinding) {
        JSONObject push = includeBinding ? object("binding", binding, "workspace", workspace,
                "member", member, "sender", sender, "previews", previews, "sound", sound,
                "enrolled", enrolled, "requestedRegistration", requestedRegistration, "pending", new JSONArray(pending),
                "recent", new JSONObject(recent)) : null;
        return object("origin", origin, "cookie", cookie, "push", push);
    }

    static PushBinding restore(JSONObject session) {
        JSONObject saved = session.optJSONObject("push");
        if (saved == null) return null;
        try {
            PushBinding value = new PushBinding(session.optString("origin"), session.optString("cookie"),
                    saved.optString("workspace"), saved.optString("member"),
                    saved.optString("sender"), saved.optString("binding"));
            value.enrolled = Boolean.TRUE.equals(saved.opt("enrolled"));
            value.previews = Boolean.TRUE.equals(saved.opt("previews"));
            value.sound = Boolean.TRUE.equals(saved.opt("sound"));
            value.requestedRegistration = value.enrolled || Boolean.TRUE.equals(saved.opt("requestedRegistration"));
            JSONObject recent = saved.optJSONObject("recent");
            if (recent != null) {
                var ids = recent.keys();
                while (ids.hasNext()) {
                    String id = ids.next();
                    String key = recent.optString(id);
                    if (uuid(id) && (key.isEmpty() || uuid(key))) value.remember(id, key);
                }
            }
            JSONArray pending = saved.optJSONArray("pending");
            if (pending != null) for (int i = 0; i < pending.length() && i < 32; i++) {
                String id = pending.optString(i);
                if (uuid(id) && !value.pending.contains(id)) value.pending.addLast(id);
            }
            return value;
        } catch (IllegalArgumentException malformed) {
            return null;
        }
    }

    JSONObject removal() {
        return object("workspaceId", workspace, "memberId", member, "binding", binding);
    }

    static JSONObject destination() {
        return object("platform", "android", "environment", "production");
    }

    private static String timeZone() {
        String zone = ZoneId.systemDefault().getId();
        // Android can report a custom GMT offset instead of a regional zone.
        // The server accepts IANA names. Phone quiet hours are always off.
        return ZoneId.getAvailableZoneIds().contains(zone) ? zone : "Etc/UTC";
    }

    static boolean validFid(String fid) {
        return fid != null && FID.matcher(fid).matches();
    }

    JSONObject registration(String fid) {
        if (!validFid(fid)) throw new IllegalArgumentException();
        return object("platform", "android", "environment", "production", "workspaceId", workspace,
                "memberId", member, "binding", binding, "fid", fid, "preferences",
                object("previews", previews, "sound", sound, "quietHours", false,
                        "pauseUntil", 0, "quietStart", "22:00", "quietEnd", "08:00",
                        "timeZone", timeZone()));
    }
}
