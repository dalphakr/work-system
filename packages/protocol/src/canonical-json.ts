// RFC 8785 sorts object keys by UTF-16 code units, including numeric-looking keys.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value))
    return JSON.stringify(value);
  if (typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value))
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return (
      "{" +
      entries
        .map(([k, v]) => `${canonicalJson(k)}:${canonicalJson(v)}`)
        .join(",") +
      "}"
    );
  }
  throw new TypeError("Expected an I-JSON value.");
}
