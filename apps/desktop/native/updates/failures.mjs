import reasons from "./failures.json" with { type: "json" };

// Exit codes carry a category across the process boundary without OS diagnostics.
export function failureExitCode(error, fallback) {
  if (["ENOSPC", "EDQUOT"].includes(error?.code)) return 73;
  if (["EPERM", "EACCES", "EROFS"].includes(error?.code)) return 74;
  return fallback;
}

export function retrySnapshot(raw, target) {
  const failure = JSON.parse(raw);
  if (
    failure?.build !== target.build ||
    !Object.hasOwn(reasons, failure.failureStage)
  )
    return null;
  const stage = failure.failureStage;
  const table = reasons[stage];
  const fallback = stage === "backup" ? 75 : 76;
  return {
    failureStage: stage,
    failureReason: Object.hasOwn(table, failure.code)
      ? table[failure.code]
      : table[fallback],
  };
}
