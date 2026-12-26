package app.worksystem.mobile;

import android.util.Base64;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;

import okhttp3.Response;
import org.json.JSONObject;

/** A single read from GitHub, delivered to the bundled renderer in bounded chunks. */
final class MediaTransfer implements Closeable {
    private static final int CHUNK = 192 * 1024;
    private final Response response;
    private final DataInputStream input;
    private final String origin;
    private final int size;
    private final String mime;
    private final String revision;
    private int offset;

    MediaTransfer(Response response, String origin) throws IOException {
        this.response = response;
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
        input = new DataInputStream(response.body().byteStream());
    }

    JSONObject metadata() {
        return WorkspaceClient.object("status", 200, "size", size, "mime", mime, "revision", revision);
    }

    synchronized JSONObject next(String address, int start) throws IOException {
        if (!origin.equals(address) || offset != start || offset >= size) throw new IOException();
        byte[] bytes = new byte[Math.min(size - offset, CHUNK)];
        input.readFully(bytes);
        offset += bytes.length;
        return WorkspaceClient.object("offset", start, "data", Base64.encodeToString(bytes, Base64.NO_WRAP));
    }

    @Override public void close() { response.close(); }
}
