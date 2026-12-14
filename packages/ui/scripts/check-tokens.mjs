// Finds colors, spacing, and arbitrary values that bypass the design tokens.
// Usage: node scripts/check-tokens.mjs
// A line can be exempted by putting "token-check-ignore-next-line: <reason>" in a comment on the line above.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const packageRoot = join(import.meta.dirname, "..");
const sourceRoot = join(packageRoot, "src");

// Files that define the tokens themselves.
const tokenDefinitionFiles = new Set(["src/styles/tokens.css"]);

// Upstream base-nova components keep their own internal geometry, so only color rules apply there.
const colorOnlyDirectory = "src/components/ui/";

// Tailwind spacing steps that match the Figma spacing variables (4px per step).
const spacingSteps = new Set([
  "0",
  "0.5",
  "1",
  "1.5",
  "2",
  "2.5",
  "3",
  "4",
  "5",
  "6",
  "8",
  "10",
  "12",
  "16",
  "20",
  "24",
  "28",
  "32",
  "36",
]);

const colorLiteral =
  /(?<![\w&-])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/;
const paletteColorClass =
  /(?<![\w-])(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|fill|stroke|outline|from|via|to|shadow|divide|placeholder|caret|decoration|accent)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\d{2,3})?(?:\/\d+)?(?![\w-])/;
const spacingClass =
  /^-?(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y)-([\d.]+|px)$/;
const pureTokenReference = /^\[var\(--[\w-]+\)\]$|^\(--[\w-]+\)$/;

function listFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return listFiles(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

// Splits "md:hover:px-[3px]" into its variants and returns the utility part ("px-[3px]").
function utilityOf(classToken) {
  let depth = 0;
  let lastColon = -1;
  for (let index = 0; index < classToken.length; index += 1) {
    const character = classToken[index];
    if (character === "[" || character === "(") depth += 1;
    if (character === "]" || character === ")") depth -= 1;
    if (character === ":" && depth === 0) lastColon = index;
  }
  return classToken.slice(lastColon + 1).replace(/^!/, "");
}

function findClassProblems(line) {
  const problems = [];
  for (const classToken of line.split(/[\s"'`{}]+/)) {
    const utility = utilityOf(classToken);
    const arbitraryValue = utility.match(/-(\[.+\]|\(.+\))$/);
    if (arbitraryValue && !pureTokenReference.test(arbitraryValue[1])) {
      problems.push(`arbitrary value "${classToken}"`);
    } else if (/^\[[\w-]+:.+\]$/.test(utility)) {
      problems.push(`arbitrary property "${classToken}"`);
    }
    const spacing = utility.match(spacingClass);
    if (spacing && !spacingSteps.has(spacing[1])) {
      problems.push(`spacing outside the scale "${classToken}"`);
    }
  }
  return problems;
}

const findings = [];
for (const file of listFiles(sourceRoot)) {
  const relativePath = relative(packageRoot, file);
  if (tokenDefinitionFiles.has(relativePath)) continue;
  const checkClasses =
    file.endsWith(".tsx") && !relativePath.startsWith(colorOnlyDirectory);
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    if (lines[index - 1]?.includes("token-check-ignore-next-line")) return;
    const problems = [];
    if (colorLiteral.test(line)) problems.push("color literal");
    const paletteMatch = line.match(paletteColorClass);
    if (paletteMatch) problems.push(`palette color "${paletteMatch[0]}"`);
    if (checkClasses) problems.push(...findClassProblems(line));
    for (const problem of problems)
      findings.push(`${relativePath}:${index + 1} ${problem}`);
  });
}

if (findings.length > 0) {
  console.error(findings.join("\n"));
  console.error(`\n${findings.length} value(s) bypass the design tokens.`);
  process.exit(1);
}
console.log("Token check passed.");
