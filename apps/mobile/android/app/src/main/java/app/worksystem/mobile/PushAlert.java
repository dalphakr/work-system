package app.worksystem.mobile;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Map;
import java.util.regex.Pattern;

/** Only literal text and the two local channels can affect notification rendering. */
final class PushAlert {
    static final String MESSAGES = "work-system.messages";
    static final String SILENT = "work-system.silent";
    static final String TITLE = "Work System";
    static final String BODY = "You have a new notification.";

    private static final Pattern VIEW = Pattern.compile("(?:thread|channel):[^\\p{Cntrl}]{1,200}");
    private static final Pattern DIGEST = Pattern.compile("[0-9a-f]{64}");

    final String binding, id, channel, title, body;

    static boolean validView(String view) {
        return view.isEmpty() || VIEW.matcher(view).matches();
    }

    // NT-13. Unknown visibility and older payloads retain foreground
    // suppression. A known empty view means no conversation is on screen.
    boolean outside(String view, String digest) {
        if (view == null || digest == null || !DIGEST.matcher(digest).matches()) return false;
        return view.isEmpty() || !digest.equals(sha256(id + "\n" + view));
    }

    static String sha256(String value) {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(64);
            for (byte b : bytes) {
                hex.append(Character.forDigit((b >>> 4) & 15, 16));
                hex.append(Character.forDigit(b & 15, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private PushAlert(PushBinding target, String id, String requested, String title, String body) {
        this.binding = target.binding;
        this.id = id;
        this.channel = target.sound && MESSAGES.equals(requested) ? MESSAGES : SILENT;
        this.title = target.previews && !title.isEmpty() ? title : TITLE;
        this.body = target.previews && !body.isEmpty() ? body : BODY;
    }

    static PushAlert from(PushBinding target, String sender, Map<String, String> data) {
        String id = data.get("wsNoticeId");
        if (!target.accepts(sender, data.get("wsBinding"), id) || target.seen(id)) return null;
        String channel = data.get("wsChannel");
        String title = data.get("wsTitle"), body = data.get("wsBody");
        if ((!MESSAGES.equals(channel) && !SILENT.equals(channel)) || title == null || body == null) return null;
        return new PushAlert(target, id, channel, title, body);
    }

    static String tag(String binding, String id) {
        return "ws:" + binding + ":" + id;
    }

    static String deliveredId(String binding, String tag) {
        String prefix = tag(binding, "");
        if (tag == null || !tag.startsWith(prefix)) return null;
        String id = tag.substring(prefix.length());
        return PushBinding.uuid(id) ? id : null;
    }
}
