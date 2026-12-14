import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Failure } from "./fields";

export function SettingsForm({
  action,
  children,
  save,
  afterSave,
  success,
  reset = false,
}: {
  action: string;
  children: ReactNode;
  save: (data: FormData) => Promise<unknown>;
  afterSave?: () => void;
  success?: string;
  reset?: boolean;
}) {
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<unknown>(null);
  const pending = useRef(false);
  const saving = status === "saving";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    pending.current = true;
    setError(null);
    setStatus("saving");
    try {
      await save(data);
      if (reset) form.reset();
      setStatus("saved");
      afterSave?.();
    } catch (cause) {
      setError(cause);
      setStatus("idle");
    } finally {
      pending.current = false;
    }
  }
  return (
    <form
      className="grid gap-3"
      onSubmit={submit}
      onChange={() => {
        if (!pending.current) {
          setStatus("idle");
          setError(null);
        }
      }}
    >
      <fieldset disabled={saving} className="grid min-w-0 gap-3">
        {children}
      </fieldset>
      <Failure error={error} />
      {status === "saved" && success && (
        <p role="status" className="text-sm">
          {success}
        </p>
      )}
      <Button
        type="submit"
        disabled={saving}
        aria-busy={saving}
        className="justify-self-start"
      >
        {saving && <Spinner aria-hidden />}
        {saving ? "Saving…" : action}
      </Button>
    </form>
  );
}
