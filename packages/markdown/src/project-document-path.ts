export function isProjectDocumentEmbed(path: string) {
  return /\.(?:base|canvas)$/i.test(path);
}

/** The view an embed such as `![[tasks.base#Board]]` names after its "#". */
export function embeddedView(target: string) {
  const hash = target.indexOf("#");
  return hash < 0 ? undefined : target.slice(hash + 1) || undefined;
}
