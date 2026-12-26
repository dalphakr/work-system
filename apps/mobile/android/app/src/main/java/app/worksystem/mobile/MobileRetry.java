package app.worksystem.mobile;

import java.util.regex.Pattern;

/** Only fixed, server-recognized request identities allow a write to be replayed. */
final class MobileRetry {
    private MobileRetry() {}
    private static final Pattern ID = Pattern.compile(
            "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern READ = Pattern.compile(
            "(?:.*\\.)?(?:get|list|describe|rows|read|readAtRef|listTree|listInChannel|listReplies"
            + "|getSummary|listMembers|listAgents|listFollowed|listSent|listSentChannels|listShares"
            + "|listFiles|listMentions|mentionable|mentionableAgents|shareTargets|savedCount"
            + "|getConversation|getChannel|getThread|getOrigin|getInfo)");

    static boolean permitted(String command, String postId, String shareId) {
        switch (command) {
            case "thread.create":
            case "attachment.upload":
                return ID.matcher(postId).matches();
            case "thread.share":
                return ID.matcher(shareId).matches();
            case "search.threads":
            case "search.members":
            case "search.channels":
            case "metric.query":
                return true;
            default:
                return READ.matcher(command).matches();
        }
    }
}
