package app.worksystem.mobile;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;
import static org.junit.Assert.*;

public final class RoomTranscriptionTest {
    @Test public void chunkClockAndPartialTailsIncludeOnlyCapturedSamples() {
        var times = new ArrayList<Long>();
        var packets = new ArrayList<byte[]>();
        var stream = new RoomPcm((start, packet) -> {
            times.add(start);
            packets.add(packet);
        });
        short[] input = new short[16801];
        Arrays.fill(input, (short) 0x81ab);
        assertTrue(stream.append(input, input.length));
        assertEquals(List.of(0L, 500L), times);
        stream.flush();
        stream.flush();
        assertEquals(List.of(0L, 500L, 1000L), times);
        assertTrue(stream.append(input, 7999));
        assertTrue(stream.append(input, 16));
        stream.flush();
        assertEquals(List.of(0L, 500L, 1000L, 1050L, 1550L), times);
        assertEquals(List.of(16000, 16000, 1602, 16000, 30), packets.stream().map(p -> p.length).toList());
        for (byte[] packet : packets) {
            for (int i = 0; i < packet.length; i += 2) {
                assertEquals((byte) 0xab, packet[i]);
                assertEquals((byte) 0x81, packet[i + 1]);
            }
        }
    }

    @Test public void muteInterruptsAndAnExplicitResumeResetsItsCounter() {
        var stream = new RoomPcm((start, bytes) -> {});
        assertTrue(stream.append(new short[47999], 47999));
        assertFalse(stream.append(new short[1], 1));
        stream.flush();
        assertTrue(stream.append(new short[16000], 16000));
    }

    @Test public void onlyLocalModelPathsAreRouted() {
        String site = "https://appassets.androidplatform.net";
        for (String model : List.of("ggml-base-q5_1.bin", "segmentation.onnx", "embed.onnx")) {
            String path = "speech/" + model;
            assertEquals(path, RoomAssets.path(site, site + "/" + path));
            assertNull(RoomAssets.path(site, site + ".example/" + path));
            assertNull(RoomAssets.path(site, site + "/" + path + "?remote=true"));
            assertNull(RoomAssets.path(site, "http://example.test/" + path));
        }
        assertNull(RoomAssets.path(site, site + "/speech/../index.html"));
        assertNull(RoomAssets.path(site, site + "/speech/unknown.onnx"));
    }
}
