import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import { RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { catalogKey } from "./catalog-data";
import {
  type PackageUpload,
  selectPackage,
  stagePackage,
} from "./package-install";

export function PackageUpdate(
  p: Pick<ScreenProps, "command" | "session"> & {
    pluginId: string;
    disabled: boolean;
  },
) {
  const client = useQueryClient();
  const [selection, setSelection] = useState<PackageUpload>();
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const check = useMutation({
    mutationFn: async (zip: PackageUpload) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      return stagePackage(p, p.pluginId, zip, controller.signal);
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: catalogKey(p.session) }),
  });
  return (
    <fieldset className="grid gap-2" disabled={p.disabled || check.isPending}>
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="Update package ZIP"
        accept=".zip,application/zip"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          const zip = selectPackage(file);
          setSelection(zip);
          check.mutate(zip);
        }}
      />
      <Button variant="outline" onClick={() => picker.current?.click()}>
        {check.isPending ? "Checking…" : "Upload new version"}
      </Button>
      {check.error && selection && (
        <>
          <p role="alert">
            {selection.file.name}: {check.error.message}
          </p>
          <Button variant="outline" onClick={() => check.mutate(selection)}>
            <RotateCwIcon data-icon="inline-start" />
            Try again
          </Button>
        </>
      )}
      {check.data && (
        <p role="status">
          {check.data.changed
            ? "Package checked."
            : "This package has already been checked."}
        </p>
      )}
    </fieldset>
  );
}
