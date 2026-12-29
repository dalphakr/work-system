package app.worksystem.mobile;

import org.junit.Test;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class MobileRetryTest {
    private final String id = "c4973408-d988-4538-b43e-6eddd87c9f32";

    @Test public void onlyIdenticalReplaysAreEligible() {
        assertTrue(MobileRetry.permitted("thread.create", id, ""));
        assertTrue(MobileRetry.permitted("thread.share", "", id));
        assertTrue(MobileRetry.permitted("attachment.upload", id, ""));
        assertFalse(MobileRetry.permitted("thread.create", "", id));
        assertFalse(MobileRetry.permitted("thread.share", id, ""));
        assertFalse(MobileRetry.permitted("attachment.upload", "invalid", ""));
    }

    @Test public void aWriteDoesNotBecomeSafeJustBecauseItHasAnId() {
        for (String name : new String[]{"auth.signIn", "me.updateProfile", "thread.delete",
                "thread.update", "thread.publish", "dm.createGroup", "channel.create", "channel.markRead",
                "projects.issue.createFromThread", "reaction.add"}) {
            assertFalse(name, MobileRetry.permitted(name, id, id));
        }
        assertTrue(MobileRetry.permitted("projects.files.readAtRef", "", ""));
        assertTrue(MobileRetry.permitted("thread.listReplies", "", ""));
    }
}
