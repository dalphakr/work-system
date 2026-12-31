// Fetch only at build time. The browser and native clients load the same
// immutable, local model files. An air-gapped builder can supply a populated
// directory via WORK_SYSTEM_SPEECH_MODELS, subject to the same digest checks.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const releases = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
const models = new Map([
  [
    "ggml-base-q5_1.bin",
    {
      url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin",
      hash: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    },
  ],
  [
    "segmentation.onnx",
    {
      url:
        releases +
        "/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
      archive:
        "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
      entry: "sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
      hash: "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079",
    },
  ],
  [
    "embed.onnx",
    {
      url:
        releases +
        "/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx",
      hash: "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498",
    },
  ],
]);

function verify(name, bytes, hash) {
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw new Error("Unexpected model digest for " + name);
  return bytes;
}
async function download(url) {
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok)
        throw new Error("Model download failed with HTTP " + response.status);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

async function model(name) {
  const info = models.get(name);
  if (!info) throw new Error("Unknown model");
  const local = process.env.WORK_SYSTEM_SPEECH_MODELS;
  const root =
    local ||
    fileURLToPath(
      new URL("../node_modules/.cache/work-system/speech", import.meta.url),
    );
  const path = join(root, name);
  try {
    return verify(name, await readFile(path), info.hash);
  } catch (error) {
    if (local || error.code !== "ENOENT") throw error;
  }
  await mkdir(root, { recursive: true });
  const temporary = path + "." + randomUUID();
  try {
    let bytes = await download(info.url);
    if (info.archive) {
      await writeFile(temporary, verify(name, bytes, info.archive), {
        flag: "wx",
      });
      const { stdout } = await promisify(execFile)(
        "tar",
        ["-xOjf", temporary, info.entry],
        { encoding: "buffer", maxBuffer: 16 * 1024 ** 2 },
      );
      bytes = stdout;
    }
    await writeFile(temporary, verify(name, bytes, info.hash));
    await rename(temporary, path);
    return bytes;
  } finally {
    await rm(temporary, { force: true });
  }
}

export function speechAssets() {
  return {
    name: "work-system-device-speech",
    configureServer(server) {
      server.middlewares.use("/speech/", (req, res, next) => {
        const name = req.url?.split("?")[0]?.slice(1);
        if (!models.has(name)) return next();
        model(name).then((bytes) => {
          res.setHeader("Content-Type", "application/octet-stream");
          res.end(bytes);
        }, next);
      });
    },
    async generateBundle() {
      for (const name of models.keys()) {
        this.emitFile({
          type: "asset",
          fileName: "speech/" + name,
          source: await model(name),
        });
      }
    },
  };
}
