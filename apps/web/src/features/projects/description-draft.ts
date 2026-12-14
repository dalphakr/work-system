import { z } from "zod";
import {
  readStorage,
  readStorageJson,
  type StorageTarget,
  writeStorage,
} from "../../storage.ts";

const record = z.object({
  id: z.uuid(),
  base: z.string(),
  stopped: z.boolean(),
});
export type DescriptionRequest = z.infer<typeof record>;

// The draft body and its request receipt share the account/issue/device scope.
export class DescriptionDraft {
  private storage: StorageTarget;
  private draftKey: string;
  private fallback: DescriptionRequest | undefined;
  constructor(storage: StorageTarget, draftKey: string) {
    this.storage = storage;
    this.draftKey = draftKey;
  }
  read() {
    if (this.fallback) return this.fallback;
    return record.safeParse(
      readStorageJson(this.draftKey + "/description", this.storage),
    ).data;
  }
  start(id: string, base: string) {
    const value = { id, base, stopped: false };
    this.write(value);
    return value;
  }
  owns(request: DescriptionRequest) {
    const current = this.read();
    if (current?.id !== request.id || current.stopped) return false;
    if (this.fallback?.id === request.id) return true;
    const raw = readStorage(this.draftKey, this.storage);
    if (raw === null) return request.base === "";
    try {
      return (
        z.object({ body: z.string() }).parse(JSON.parse(raw)).body ===
        request.base
      );
    } catch {
      return false;
    }
  }
  stop() {
    const current = this.read();
    if (!current || current.stopped) return;
    this.write({ ...current, base: "", stopped: true });
    return current.id;
  }
  private write(value: DescriptionRequest) {
    this.fallback = writeStorage(
      this.draftKey + "/description",
      JSON.stringify(value),
      this.storage,
    )
      ? undefined
      : value;
  }
}
