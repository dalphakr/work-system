package app.worksystem.mobile;

import static org.junit.Assert.*;

import org.junit.Test;

public class WorkspaceOriginTest {
    @Test public void localTransportIsExplicit() {
        for (String site : new String[]{"http://localhost:3210", "http://10.0.2.2", "http://server.local",
                            "http://192.168.1.25", "http://[::1]:8080"}) {
            assertThrows(IllegalArgumentException.class, () -> WorkspaceOrigin.validate(site, false));
            assertEquals(site, WorkspaceOrigin.validate(site, true));
        }
    }

    @Test public void registrationIsNotAnArbitraryUrl() {
        for (String site : new String[]{"file:///app.html", "http://example.org", "http://172.32.0.1",
                "https://account@server.test", "http://localhost#end", "https://workspace.example/path",
                "https://workspace.example?arg=1", "https://workspace.example:0"}) {
            assertThrows(IllegalArgumentException.class, () -> WorkspaceOrigin.validate(site, true));
        }
        assertEquals("https://server.test", WorkspaceOrigin.validate("https://server.test", false));
    }

    @Test public void privatePostsCannotMirrorOrPublishPullChanges() {
        assertTrue(WorkspaceOrigin.mobilePost("public", false, false, false));
        assertTrue(WorkspaceOrigin.mobilePost("private", false, false, false));
        assertFalse(WorkspaceOrigin.mobilePost("private", true, false, false));
        assertFalse(WorkspaceOrigin.mobilePost("private", false, true, false));
        assertFalse(WorkspaceOrigin.mobilePost("private", false, false, true));
        assertFalse(WorkspaceOrigin.mobilePost("unknown", false, false, false));
        assertFalse(WorkspaceOrigin.mobilePost("public", false, true, false));
        assertFalse(WorkspaceOrigin.mobilePost("public", false, false, true));
    }

    @Test public void issueEditsNeverConfirmPullChanges() {
        for (String status : new String[]{"need_review", "closed", "completed"}) {
            assertFalse(WorkspaceOrigin.issueEdit(status, false, false));
            assertTrue(WorkspaceOrigin.issueEdit(status, true, false));
            assertFalse(WorkspaceOrigin.issueEdit(status, true, true));
        }
        for (String status : new String[]{"", "backlog", "todo", "in_progress"}) {
            assertTrue(WorkspaceOrigin.issueEdit(status, false, false));
            assertFalse(WorkspaceOrigin.issueEdit(status, false, true));
        }
    }
}
