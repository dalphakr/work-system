package app.worksystem.mobile;

import android.webkit.WebResourceResponse;

import java.io.Closeable;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

import okhttp3.Call;
import okhttp3.Response;
import org.json.JSONObject;

/** Streams one previously authorized response to the local renderer. */
final class MediaTransfer implements Closeable {
    private final Response response;
    private final Call call;
    private final String origin;
    private final int size;
    private final String mime;
    private final String revision;
    private boolean consumed;

    MediaTransfer(Call call, Response response, String origin) throws IOException {
        this.response = response;
        this.call = call;
        this.origin = origin;
        String contentType = response.header("Content-Type", "");
        mime = contentType.split(";")[0].trim();
        long length = response.body().contentLength();
        long limit = mime.equals("application/pdf") ? 50L << 20 :
                mime.matches("(audio|video)/[a-z0-9.+-]+") ? 100L << 20 : 0;
        revision = response.header("X-Work-System-Revision", "");
        if (limit == 0 || length < 0 || length > limit || !revision.matches("[0-9a-f]{40}(?:[0-9a-f]{24})?")) {
            throw new IOException("File metadata unavailable");
        }
        size = (int) length;
    }

    JSONObject metadata() {
        return WorkspaceClient.object("status", 200, "size", size, "mime", mime,
                "revision", revision, "localStream", true);
    }

    synchronized WebResourceResponse open(String address) {
        if (!origin.equals(address) || consumed || call.isCanceled()) return null;
        consumed = true;
        Map<String,String> headers = new HashMap<>();
        headers.put("Cache-Control","private, no-store");
        headers.put("Content-Length", Integer.toString(size));
        headers.put("Content-Security-Policy","default-src 'none'");
        headers.put("X-Content-Type-Options","nosniff");
        return new WebResourceResponse("application/octet-stream",null,200,"OK",headers,
                response.body().byteStream());
    }

    @Override public void close() {
        call.cancel();
        response.close();
    }
}
