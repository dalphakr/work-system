import { MultiFileDiff } from "@pierre/diffs/react";
import { diffOptions, diffThemeStyle } from "@work-system/ui/patterns/pr/diff";

export function DefinitionYamlDiff({
  name,
  before,
  after,
}: {
  name: string;
  before: string | null;
  after: string | null;
}) {
  const fileName = `${name}.yaml`;
  return (
    <MultiFileDiff
      oldFile={{ name: fileName, contents: before ?? "" }}
      newFile={{ name: fileName, contents: after ?? "" }}
      options={diffOptions}
      style={diffThemeStyle}
    />
  );
}
