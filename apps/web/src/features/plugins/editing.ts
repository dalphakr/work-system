/** Serialize the server's dirty flag for one issued view, including autosave. */
export function pluginEdits(persist: (dirty: boolean) => Promise<unknown>) {
  let dirty = false;
  let version = 0;
  let latest = 0;
  let recorded = false;
  let pending = Promise.resolve();
  let pendingClean = false;
  let lastFailure: number | undefined;

  function enqueue(value: boolean) {
    // A save reply and a guest notification can acknowledge the same edit.
    // Share that write (including failure) only while it is last in this view.
    if (!value && pendingClean) return pending;
    pendingClean = !value;
    const sequence = ++latest;
    pending = pending
      .catch(() => {})
      .then(async () => {
        try {
          if (recorded !== value) {
            await persist(value);
            recorded = value;
          }
          if (!value && sequence === latest) dirty = false;
        } catch (error) {
          lastFailure = sequence;
          throw error;
        } finally {
          if (sequence === latest) pendingClean = false;
        }
      });
    return pending;
  }
  return {
    get dirty() {
      return dirty;
    },
    mark(value: boolean) {
      if (value) {
        dirty = true;
        version++;
      }
      return enqueue(value);
    },
    async save(request: () => Promise<boolean>, flushClean = false) {
      const start = version;
      const failure = lastFailure;
      // Only a later save can retry a settled failure. Re-establish the dirty
      // flag without counting a new edit or assuming the guest saved.
      if (failure === latest) await enqueue(true);
      else await pending;
      if (!dirty && !flushClean) return true;
      if (
        !(await request()) ||
        (dirty && start !== version) ||
        failure !== lastFailure
      )
        return false;
      await enqueue(false);
      return !dirty;
    },
    settled: () => pending,
  };
}
