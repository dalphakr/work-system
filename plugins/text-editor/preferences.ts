export type DisplayOptions = {
  lineNumbers?: boolean;
  minimap?: boolean;
};

export function display(
  options: DisplayOptions | undefined,
  width: number,
  preview: boolean,
) {
  const numbers = options?.lineNumbers !== false;
  return {
    lineNumbers: numbers ? ("on" as const) : ("off" as const),
    lineDecorationsWidth: numbers ? 16 : 8,
    folding: numbers && !preview,
    minimap: {
      enabled: !preview && options?.minimap !== false && width >= 600,
    },
  };
}
