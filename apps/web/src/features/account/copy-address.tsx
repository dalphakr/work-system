import { useMutation } from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import { copyText } from "../../clipboard";
import { Failure, Field } from "./fields";

export function CopyAddress({
  label,
  address,
}: {
  label: string;
  address: string;
}) {
  const copy = useMutation({ mutationFn: () => copyText(address) });
  return (
    <div className="grid gap-2">
      <Field label={label} value={address} readOnly />
      <Button
        className="justify-self-start"
        variant="outline"
        size="sm"
        onClick={() => copy.mutate()}
        aria-label={`Copy ${label}`}
      >
        Copy
      </Button>
      <Failure error={copy.error} />
    </div>
  );
}
