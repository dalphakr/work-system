export function fileTransition() {
  let generation = 0;
  let closed = false;

  return {
    async switchFile(
      flush: () => Promise<boolean>,
      activate: () => Promise<void> | void,
    ): Promise<boolean> {
      if (closed) return false;
      const attempt = ++generation;
      if (!(await flush())) return false;
      if (closed || attempt !== generation) return false;
      await activate();
      return !closed && attempt === generation;
    },
    stayCurrent(): boolean {
      if (closed) return false;
      ++generation;
      return true;
    },
    close() {
      closed = true;
      ++generation;
    },
  };
}
