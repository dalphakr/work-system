/** This switch belongs to the bundled target. A user agent or server cannot opt in. */
export function isIPad() {
  return import.meta.env?.MODE === "ipad";
}

export function hasIPadFiles() {
  return isIPad() && !window.workSystemLocal;
}
