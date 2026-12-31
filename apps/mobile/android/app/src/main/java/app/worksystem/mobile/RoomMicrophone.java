package app.worksystem.mobile;

import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.SystemClock;
import org.json.JSONArray;
import static app.worksystem.mobile.WorkspaceClient.object;

/** The only source is a physical input. No projection, voice-call or mix source. */
final class RoomMicrophone {
    private final AudioManager manager;
    private final RoomPcm pcm;
    private final short[] buffer = new short[1600];
    private AudioRecord record;
    private int route;
    private long lastRead;

    RoomMicrophone(AudioManager manager, RoomPcm pcm) {
        this.manager = manager;
        this.pcm = pcm;
    }

    private static boolean microphone(AudioDeviceInfo input) {
        return switch (input.getType()) {
            case AudioDeviceInfo.TYPE_BUILTIN_MIC, AudioDeviceInfo.TYPE_WIRED_HEADSET,
                 AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE,
                 AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET -> true;
            default -> false;
        };
    }

    static JSONArray devices(AudioManager manager, boolean granted) {
        JSONArray result = new JSONArray();
        for (AudioDeviceInfo device : manager.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (!microphone(device)) continue;
            if (result.length() == 0) result.put(object("id", "default", "name", "System microphone"));
            if (granted) {
                String name = device.getType() == AudioDeviceInfo.TYPE_BUILTIN_MIC
                        ? "Built-in microphone" : device.getProductName().toString();
                result.put(object("id", String.valueOf(device.getId()), "name", name));
            }
        }
        return result;
    }

    void open(String requested) {
        if (manager.isMicrophoneMute()) throw new IllegalStateException();
        AudioDeviceInfo selected = null;
        for (AudioDeviceInfo device : manager.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (microphone(device) && requested.equals(String.valueOf(device.getId()))) selected = device;
        }
        if (selected == null && !"default".equals(requested)) throw new IllegalStateException();
        int min = AudioRecord.getMinBufferSize(RoomPcm.RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (min <= 0) throw new IllegalStateException();
        record = new AudioRecord.Builder()
                .setAudioSource(MediaRecorder.AudioSource.MIC)
                .setAudioFormat(new AudioFormat.Builder().setSampleRate(RoomPcm.RATE)
                        .setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(Math.max(min, RoomPcm.RATE * 2)).build();
        if (selected != null && !record.setPreferredDevice(selected)) throw new IllegalStateException();
        record.startRecording();
        var input = record.getRoutedDevice();
        if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING || input == null ||
                !microphone(input) || (selected != null && selected.getId() != input.getId())) {
            throw new IllegalStateException();
        }
        route = input.getId();
        lastRead = SystemClock.elapsedRealtime();
    }

    // Called on the same looper as pause/stop. Reads only samples already
    // available. A final read drains the hardware queue before release.
    String drain() {
        var input = record.getRoutedDevice();
        if (input == null || input.getId() != route) return "The microphone changed. Check the input and resume.";
        if (manager.isMicrophoneMute()) return "The microphone is muted.";
        if (Build.VERSION.SDK_INT >= 29) {
            var config = record.getActiveRecordingConfiguration();
            if (config != null && config.isClientSilenced()) return "Another app or Android has muted the microphone.";
        }
        if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING ||
                SystemClock.elapsedRealtime() - lastRead > 1_000) {
            return "Microphone input was interrupted. Check the input and resume.";
        }
        for (int i = 0; i < 12; i++) {
            int n = record.read(buffer, 0, buffer.length, AudioRecord.READ_NON_BLOCKING);
            if (n < 0) return "Couldn’t read the microphone. Check the input and resume.";
            if (n == 0) break;
            lastRead = SystemClock.elapsedRealtime();
            if (!pcm.append(buffer, n)) return "The microphone is silent. Check mute and resume.";
        }
        return null;
    }

    void release() {
        if (record == null) return;
        try { record.stop(); } catch (IllegalStateException ignored) { /* Input was already lost. */ }
        record.release();
        record = null;
    }
}
