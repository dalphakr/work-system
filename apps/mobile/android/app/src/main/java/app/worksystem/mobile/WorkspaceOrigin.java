package app.worksystem.mobile;

import java.net.URI;
import java.util.Locale;

/** A registration is an exact origin, never a URL prefix. */
final class WorkspaceOrigin {
    private WorkspaceOrigin() {}

    static boolean mobilePost(String visibility, boolean mirror, boolean pull, boolean review) {
        return !pull && !review && ("public".equals(visibility)
                || ("private".equals(visibility) && !mirror));
    }

    static boolean issueEdit(String status, boolean issueOnly, boolean confirmsMerge) {
        return !confirmsMerge && (issueOnly || status.isEmpty() || status.equals("backlog")
                || status.equals("todo") || status.equals("in_progress"));
    }

    static String validate(String candidate, boolean localConfirmed) {
        URI uri = URI.create(candidate);
        String host = uri.getHost();
        int port = uri.getPort();
        if (host == null || host.isEmpty() || uri.getRawUserInfo() != null
                || !uri.getRawPath().isEmpty() || uri.getRawQuery() != null
                || uri.getRawFragment() != null || port == 0 || port > 65535
                || !candidate.equals(uri.getScheme() + "://" + host + (port < 0 ? "" : ":" + port))) {
            throw new IllegalArgumentException("Enter a workspace address.");
        }
        if (!"https".equals(uri.getScheme())
                && (!"http".equals(uri.getScheme()) || !localConfirmed || !localHost(host))) {
            throw new IllegalArgumentException("Use HTTPS or confirm a local network address.");
        }
        return candidate;
    }

    static boolean localHost(String host) {
        String h = host.toLowerCase(Locale.ROOT);
        if (h.equals("localhost") || h.endsWith(".local") || h.equals("[::1]")) return true;
        if (h.startsWith("[") && h.endsWith("]")) {
            return h.matches("\\[(?:f[cd][a-f0-9]{2}|fe[89ab][a-f0-9]):[a-f0-9:]+\\]");
        }
        String[] parts = h.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9]\\d?\\d?") || Integer.parseInt(part) > 255) return false;
        }
        int first = Integer.parseInt(parts[0]);
        int second = Integer.parseInt(parts[1]);
        return first == 10 || first == 127 || (first == 172 && second >= 16 && second <= 31)
                || (first == 192 && second == 168) || (first == 169 && second == 254);
    }
}
