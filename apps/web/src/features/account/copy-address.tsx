import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";
import { copyText } from "../../clipboard";

/** Keep copy feedback associated with the address that was actually copied. */
export function useAddressCopy() {
  const { mutate, reset, variables, isSuccess, isError } = useMutation({
    mutationFn: copyText,
  });
  const copied = isSuccess ? variables : undefined;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(reset, 2000);
    return () => clearTimeout(timer);
  }, [copied, reset]);
  return {
    onCopy: mutate,
    copied,
    copyFailed: isError ? variables : undefined,
  };
}
