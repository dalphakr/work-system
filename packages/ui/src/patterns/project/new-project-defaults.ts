// A syllable-based reading keeps Korean suggestions recognizable without
// modifying the project name or handling the input method's composition events.
const initials = "g|kk|n|d|tt|r|m|b|pp|s|ss||j|jj|ch|k|t|p|h".split("|");
const vowels =
  "a|ae|ya|yae|eo|e|yeo|ye|o|wa|wae|oe|yo|u|wo|we|wi|yu|eu|ui|i".split("|");
const finals = "|k|k|k|n|n|n|t|l|k|m|l|l|l|p|l|m|p|p|t|t|ng|t|t|k|t|p|t".split(
  "|",
);

function readSyllable(letter: string) {
  const index = letter.charCodeAt(0) - 0xac00;
  const stem = Math.floor(index / finals.length);
  return [
    initials[Math.floor(stem / vowels.length)],
    vowels[stem % vowels.length],
    finals[index % finals.length],
  ].join("");
}

/** PJ-04. Keep the allowed spelling and produce a usable ASCII fallback. */
export function suggestRepositoryName(name: string) {
  const text = name.trim().normalize("NFC");
  if (!text) return "";
  const slug = text
    .replace(/[\uac00-\ud7a3]/g, readSyllable)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-zA-Z0-9_.-]/gu, "-")
    .replace(/^\.+/, "")
    .slice(0, 100);
  if (/[a-zA-Z0-9]/.test(slug)) return slug;

  // Names without a Latin reading still get a distinct, stable suggestion.
  return Array.from(text, (letter) => `u${letter.codePointAt(0)?.toString(16)}`)
    .join("-")
    .slice(0, 100);
}
