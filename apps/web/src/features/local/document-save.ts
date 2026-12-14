export type FileSnapshot = {
  content: string;
  revision: string;
  source?: string;
};
export class DocumentSave {
  current: string;
  saved: FileSnapshot;
  running?: Promise<void>;
  write: (
    content: string,
    revision: string,
    source?: string,
  ) => Promise<string>;
  constructor(
    initial: FileSnapshot,
    write: (
      content: string,
      revision: string,
      source?: string,
    ) => Promise<string>,
  ) {
    this.saved = initial;
    this.current = initial.content;
    this.write = write;
  }
  accept(snapshot: FileSnapshot) {
    if (
      this.running ||
      this.current !== this.saved.content ||
      (snapshot.revision === this.saved.revision &&
        snapshot.source === this.saved.source)
    )
      return false;
    this.current = snapshot.content;
    this.saved = snapshot;
    return true;
  }
  flush(): Promise<void> {
    if (this.running) return this.running;
    if (this.current === this.saved.content) return Promise.resolve();
    this.running = this.drain().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private async drain() {
    while (this.saved.content !== this.current) {
      const content = this.current,
        revision = await this.write(
          content,
          this.saved.revision,
          this.saved.source,
        );
      this.saved = { ...this.saved, content, revision };
    }
  }
}
