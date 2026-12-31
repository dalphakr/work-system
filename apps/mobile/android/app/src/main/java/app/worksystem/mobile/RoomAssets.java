package app.worksystem.mobile;

/** Workers resolve these absolute URLs at the app origin, outside /assets/. */
final class RoomAssets {
    static String path(String site, String url) {
        if (!url.startsWith(site + "/speech/")) return null;
        String asset = url.substring(site.length() + 1);
        return switch (asset) {
            case "speech/ggml-base-q5_1.bin", "speech/embed.onnx", "speech/segmentation.onnx" -> asset;
            default -> null;
        };
    }
}
