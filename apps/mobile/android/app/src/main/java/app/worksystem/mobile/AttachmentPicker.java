package app.worksystem.mobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.provider.MediaStore;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient.FileChooserParams;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Pick a user-selected resource. Never grant the renderer general filesystem access. */
final class AttachmentPicker {
    static final int REQUEST = 21;
    private static final int CAMERA_GRANT = Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final Activity host;
    private final String authority;
    private final List<File> captured = new ArrayList<>();
    private ValueCallback<Uri[]> pending;
    private boolean multiple;
    private File photo;
    private Uri output;

    AttachmentPicker(Activity host) {
        this.host = host;
        authority = host.getPackageName() + ".camera";
    }

    void show(ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (pending != null) {
            callback.onReceiveValue(null);
            return;
        }
        pending = callback;
        multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
        boolean images = false, videos = false, other = false;
        for (String accept : params.getAcceptTypes()) {
            if (accept == null) continue;
            for (String raw : accept.split(",")) {
                String type = raw.trim().toLowerCase(Locale.ROOT);
                if (type.startsWith("image/")) images = true;
                else if (type.startsWith("video/")) videos = true;
                else if (!type.isEmpty()) other = true;
            }
        }
        try {
            if (params.isCaptureEnabled() && images && !videos && !other) {
                capture();
                return;
            }
            boolean media = (images || videos) && !other;
            String mime = !media || (images && videos) ? "*/*" : images ? "image/*" : "video/*";
            if (media && Build.VERSION.SDK_INT >= 33) {
                Intent pick = new Intent(MediaStore.ACTION_PICK_IMAGES);
                if (!mime.equals("*/*")) pick.setType(mime);
                if (multiple) pick.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX,
                        Math.min(10, MediaStore.getPickImagesMaxLimit()));
                try {
                    host.startActivityForResult(pick, REQUEST);
                    return;
                } catch (android.content.ActivityNotFoundException unavailable) {
                    // The document provider can still filter media on devices without Photos.
                }
            }
            Intent document = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(mime).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
            if (media && images && videos) {
                document.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"image/*", "video/*"});
            }
            host.startActivityForResult(document, REQUEST);
        } catch (IOException | RuntimeException unavailable) {
            complete(Activity.RESULT_CANCELED, null);
        }
    }

    private void capture() throws IOException {
        File folder = new File(host.getCacheDir(), "camera");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException();
        photo = File.createTempFile("photo-", ".jpg", folder);
        output = FileProvider.getUriForFile(host, authority, photo);
        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, output).addFlags(CAMERA_GRANT);
        camera.setClipData(ClipData.newRawUri("Photo", output));
        host.startActivityForResult(camera, REQUEST);
    }

    void complete(int result, Intent data) {
        if (pending == null) return;
        ValueCallback<Uri[]> callback = pending;
        pending = null;
        List<Uri> selected = new ArrayList<>();
        if (photo != null) {
            if (output != null) host.revokeUriPermission(output, CAMERA_GRANT);
            if (result == Activity.RESULT_OK && output != null && photo.length() > 0) {
                captured.add(photo);
                selected.add(output);
            } else {
                photo.delete();
            }
            photo = null;
            output = null;
        } else if (result == Activity.RESULT_OK && data != null) {
            ClipData group = data.getClipData();
            if (group == null) add(selected, data.getData());
            else for (int i = 0; i < group.getItemCount(); i++) add(selected, group.getItemAt(i).getUri());
        }
        callback.onReceiveValue(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
    }

    private void add(List<Uri> selected, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme()) || authority.equals(uri.getAuthority())
                || (!multiple && !selected.isEmpty()) || selected.contains(uri)) return;
        if (host.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
                == PackageManager.PERMISSION_GRANTED) selected.add(uri);
    }

    void clear() {
        complete(Activity.RESULT_CANCELED, null);
        for (File file : captured) file.delete();
        captured.clear();
    }
}
