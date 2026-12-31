package app.worksystem.mobile;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/** One sample clock per recording, including all of its resumed intervals. */
final class RoomPcm {
    interface Sink { void audio(long startMs, byte[] pcm); }

    static final int RATE = 16_000;
    private final Sink sink;
    private final ByteBuffer chunk = ByteBuffer.allocate(RATE).order(ByteOrder.LITTLE_ENDIAN);
    private long samples;
    private int zeros;

    RoomPcm(Sink sink) { this.sink = sink; }

    boolean append(short[] data, int length) {
        for (int i = 0; i < length; i++) {
            short sample = data[i];
            zeros = sample == 0 ? zeros + 1 : 0;
            if (zeros >= 3 * RATE) return false;
            chunk.putShort(sample);
            if (!chunk.hasRemaining()) emit();
        }
        return true;
    }

    void flush() {
        if (chunk.position() > 0) emit();
        zeros = 0;
    }

    private void emit() {
        int length = chunk.position();
        long startMs = samples * 1000 / RATE;
        samples += length / 2;
        byte[] bytes = Arrays.copyOf(chunk.array(), length);
        chunk.clear();
        sink.audio(startMs, bytes);
    }
}
