/**
 * Avatar initials for a person without a photo (account and shell spec A-50).
 * Two or more words use the first letter of the first two words ("Jinsu Choi" → "JC").
 * A single word uses its first two letters ("Anna" → "AN").
 */
export function nameInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1) return (words[0] ?? "").slice(0, 2).toUpperCase();
  return words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}
