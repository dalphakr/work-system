package app.worksystem.mobile;

import static app.worksystem.mobile.WorkspaceClient.object;
import static org.junit.Assert.*;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.Buffer;
import org.json.JSONObject;
import org.junit.Test;

public class PushServerTest {
    private final String fid = "c2345678901234567890_-";
    private final String cookie = "session=fixture";
    private final String workspace = UUID.randomUUID().toString();
    private final String sender = "123456789012";
    private final List<Request> requests = new ArrayList<>();
    private int code = 200;
    private JSONObject response = object("available", true, "projectNumber", sender);
    private final PushServer server = new PushServer(new OkHttpClient.Builder().addInterceptor(chain -> {
        requests.add(chain.request());
        return new Response.Builder().request(chain.request()).code(code).message("fixture")
                .protocol(Protocol.HTTP_1_1).header("Location", "https://other.test")
                .body(ResponseBody.create(response.toString(), MediaType.get("application/json"))).build();
    }));

    private PushBinding binding(String origin) {
        return new PushBinding(origin, cookie, workspace, "member", sender);
    }

    private JSONObject posted(int index, String site, String command) throws Exception {
        Request sent = requests.get(index);
        assertEquals("POST", sent.method());
        assertEquals(site + "/api/commands/push." + command, sent.url().toString());
        assertEquals(site, sent.header("Origin"));
        assertEquals(cookie, sent.header("Cookie"));
        Buffer buffer = new Buffer();
        sent.body().writeTo(buffer);
        return new JSONObject(buffer.readUtf8());
    }

    @Test public void nativeRequestsOnlyUseTheVerifiedSessionAndFixedPaths() throws Exception {
        for (String site : new String[]{"https://example.test", "http://10.0.2.2:3210"}) {
            requests.clear();
            assertThrows(IllegalArgumentException.class, () -> binding(site + "/path"));
            if (site.startsWith("http:")) assertThrows(IllegalArgumentException.class,
                    () -> WorkspaceOrigin.validate(site, false));
            PushBinding active = binding(WorkspaceOrigin.validate(site, true));
            response = object("available", true, "projectNumber", sender);
            server.check(active);
            JSONObject status = posted(0, site, "status");
            assertEquals(2, status.length());
            assertEquals("android", status.getString("platform"));
            assertEquals("production", status.getString("environment"));
            response = object("registered", true);
            server.register(active, active.registration(fid));
            JSONObject body = posted(1, site, "register");
            assertEquals(fid, body.getString("fid"));
            assertFalse(body.has("token"));
            assertFalse(body.toString().contains(cookie));
            response = object("removed", true);
            server.unregister(active);
            JSONObject removal = posted(2, site, "unregister");
            assertEquals(3, removal.length());
            assertEquals(active.binding, removal.getString("binding"));
            assertEquals(workspace, removal.getString("workspaceId"));
            assertEquals("member", removal.getString("memberId"));
        }
    }

    @Test public void wrongProjectOldServerAndUnauthenticatedResponsesAreUnavailable() {
        PushBinding active = binding("https://example.test");
        for (JSONObject status : new JSONObject[]{object("available", false), object("available", true),
                object("available", true, "projectNumber", sender + "0"),
                object("available", "true", "projectNumber", sender),
                object("available", true, "projectNumber", Long.parseLong(sender))}) {
            response = status;
            assertThrows(PushController.Unavailable.class, () -> server.check(active));
        }
        for (int error : new int[]{400,401,403,404,405,409,501}) {
            code = error;
            assertThrows(PushController.Unavailable.class, () -> server.check(active));
        }
        code = 503;
        assertThrows(IOException.class, () -> server.check(active));
    }

    @Test public void redirectsAndUnconfirmedRegistrationsFailClosed() {
        PushBinding active = binding("http://server.local");
        for (int redirect : new int[]{301,302,303,307,308}) {
            code = redirect;
            assertThrows(IOException.class, () -> server.register(active, active.registration(fid)));
        }
        assertEquals(5, requests.size());
        code = 200;
        response = object("registered", "true");
        assertThrows(IOException.class, () -> server.register(active, active.registration(fid)));
        response = object("registered", false);
        assertThrows(IOException.class, () -> server.register(active, active.registration(fid)));
    }

    @Test public void malformedLocalStateCannotBecomeARegistration() throws Exception {
        for (String origin : new String[]{"http://public.test", "https://user@site.test", "https://site.test?q=1"}) {
            assertThrows(IllegalArgumentException.class, () -> binding(origin));
        }
        PushBinding active = binding("https://workspace.test");
        for (String bad : new String[]{null, "short", "invalid fid with spaces", fid + "\n", "a".repeat(21), "a".repeat(23),
                "a".repeat(21) + "=", "a".repeat(21) + "/", "a".repeat(21) + ":", "a".repeat(4097)}) {
            assertThrows(IllegalArgumentException.class, () -> active.registration(bad));
        }
        for (String nonce : new String[]{"063C1B51-CC43-4B97-9C37-CE4C441EA70E",
                "063c1b51-cc43-7b97-9c37-ce4c441ea70e", "1-2-3-4-5"}) {
            JSONObject session = active.session(true);
            session.getJSONObject("push").put("binding", nonce);
            assertNull(PushBinding.restore(session));
        }
    }
}
