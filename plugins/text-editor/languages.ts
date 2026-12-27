import { languages } from "monaco-editor/editor";
import "monaco-editor/basic-languages/monaco.contribution";

// Use only local Monarch grammars. The JSON, HTML, CSS and TypeScript
// language services would try to start workers in the sandbox.
languages.register({
  id: "json",
  extensions: [".json", ".jsonc", ".json5", ".jsonl", ".ndjson"],
});
languages.setMonarchTokensProvider("json", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "attribute.name"],
      [/"(?:[^"\\]|\\.)*"?/, "string"],
      [/'(?:[^'\\]|\\.)*'?/, "string"],
      [/\/\/.*/, "comment"],
      [/\/\*/, "comment", "@comment"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "constant"],
      [/[{}[\],:]/, "delimiter"],
    ],
    comment: [
      [/[^*]+/, "comment"],
      [/\*\//, "comment", "@pop"],
      [/\*/, "comment"],
    ],
  },
});
languages.register({ id: "diff", extensions: [".diff", ".patch"] });
languages.setMonarchTokensProvider("diff", {
  tokenizer: {
    root: [
      [/^@@.*/, "type"],
      [/^\+.*/, "string"],
      [/^-.*/, "keyword"],
      [/^(diff |index ).*/, "comment"],
    ],
  },
});
const aliases: Record<string, string> = {
  astro: "html",
  cfg: "ini",
  conf: "ini",
  dockerignore: "ini",
  editorconfig: "ini",
  ejs: "html",
  env: "ini",
  erb: "html",
  fish: "shell",
  gitignore: "ini",
  gql: "graphql",
  gradle: "java",
  groovy: "java",
  mm: "objective-c",
  npmrc: "ini",
  plist: "xml",
  pyi: "python",
  pyw: "python",
  rss: "xml",
  atom: "xml",
  sass: "scss",
  svelte: "html",
  toml: "ini",
  vue: "html",
  zsh: "shell",
};
export function languageOf(name: string) {
  const filename = name.toLowerCase();
  const suffix = filename.slice(filename.lastIndexOf(".") + 1);
  if (Object.hasOwn(aliases, suffix)) return aliases[suffix] ?? "plaintext";
  return (
    languages
      .getLanguages()
      .find(
        (item) =>
          item.filenames?.some((file) => file.toLowerCase() === filename) ||
          item.extensions?.includes(`.${suffix}`),
      )?.id ?? "plaintext"
  );
}
