declare module "@fugood/node-whisper-wasm/wasm/whisper-node.js" {
  import type {
    TranscribeOptions,
    TranscribeResult,
  } from "@fugood/node-whisper-wasm";

  interface WhisperModule {
    FS: {
      writeFile(path: string, data: Uint8Array): void;
      unlink(path: string): void;
    };
    __wasm_init_whisper(
      path: string,
      gpu: boolean,
      flash: boolean,
      preset: string,
      layers: number,
    ): Promise<{ ok: boolean; id: number }>;
    __wasm_transcribe(
      id: number,
      data: Float32Array,
      options: TranscribeOptions,
    ): Promise<TranscribeResult & { ok: boolean }>;
  }

  export default function createWhisper(options: {
    instantiateWasm(
      imports: WebAssembly.Imports,
      receive: (
        instance: WebAssembly.Instance,
        module: WebAssembly.Module,
      ) => void,
    ): void;
    print: () => void;
    printErr: () => void;
  }): Promise<WhisperModule>;
}

declare module "@fugood/node-whisper-wasm/wasm/whisper-node.wasm?url" {
  const url: string;
  export default url;
}

declare module "onnxruntime-web/ort-wasm-simd-threaded.wasm?url" {
  const url: string;
  export default url;
}
