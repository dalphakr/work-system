/** Serialize the server's dirty flag for one issued view, including autosave. */
export function pluginEdits(persist: (dirty: boolean) => Promise<unknown>) {
  let dirty = false;
  let version = 0;
  let latest = 0;
  let recorded = false;
  let pending = Promise.resolve();
  function mark(value: boolean) {
    const sequence = ++latest;
    if (value) {
      dirty = true;
      version++;
    }
    pending = pending
      .catch(() => {})
      .then(async () => {
        if (recorded !== value) {
          await persist(value);
          recorded = value;
        }
        if (!value && sequence === latest) dirty = false;
      });
    return pending;
  }
  return {
    get dirty() {
      return dirty;
    },
    mark,
    async save(request: () => Promise<boolean>, flushClean = false) {
      const start = version;
      await pending;
      if (!dirty && !flushClean) return true;
      if (!(await request()) || (dirty && start !== version)) return false;
      await mark(false);
      return !dirty;
    },
    settled: () => pending,
  };
}
