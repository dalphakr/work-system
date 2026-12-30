package app.worksystem.mobile;

import java.io.IOException;
import java.util.concurrent.TimeUnit;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONException;
import org.json.JSONObject;

/** Fixed native-only commands. Never forward a server body or transport diagnostic to the bridge. */
final class PushServer implements PushController.Server {
    private final OkHttpClient http;

    PushServer() { this(new OkHttpClient.Builder()); }

    PushServer(OkHttpClient.Builder builder) {
        http = builder.followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
                .callTimeout(8, TimeUnit.SECONDS).build();
    }

    private JSONObject post(PushBinding target, String name, JSONObject body)
            throws IOException, JSONException, PushController.Unavailable {
        Request request = WorkspaceClient.authenticated(target.origin, target.cookie, "/api/commands/" + name)
                .post(RequestBody.create(body.toString(), MediaType.get("application/json"))).build();
        try (Response response = http.newCall(request).execute()) {
            int status = response.code();
            if (status == 401 || status == 403 || status == 409 || status == 404
                    || status == 400 || status == 405 || status == 501) throw new PushController.Unavailable();
            if (!response.isSuccessful()) throw new IOException();
            return new JSONObject(response.peekBody(4096).string());
        }
    }

    @Override public void check(PushBinding target) throws Exception {
        JSONObject status = post(target, "push.status", PushBinding.destination());
        if (!Boolean.TRUE.equals(status.opt("available"))
                || !target.sender.equals(status.opt("projectNumber"))) throw new PushController.Unavailable();
    }

    @Override public void register(PushBinding target, JSONObject registration) throws Exception {
        if (!Boolean.TRUE.equals(post(target, "push.register", registration).opt("registered"))) {
            throw new IOException();
        }
    }

    @Override public void unregister(PushBinding target) throws Exception {
        post(target, "push.unregister", target.removal());
    }
}
