import {
  PublicAddressGuide,
  type PublicAddressViewer,
} from "@work-system/ui/screens/settings/public-address-guide";
import {
  type AddressCopyProps,
  addressCopyProps,
  SettingsCopyField,
} from "@work-system/ui/screens/settings/settings-parts";
import { CircleCheckIcon } from "lucide-react";
import { useId } from "react";

type AppAddress = { url: string | null; verified: boolean };

export function GitHubAppAddresses({
  appCreated,
  callback,
  webhook,
  viewer,
  onSetPublicAddress,
  ...copy
}: AddressCopyProps & {
  appCreated: boolean;
  callback: AppAddress;
  webhook: AppAddress;
  viewer: PublicAddressViewer;
  onSetPublicAddress?: () => void;
}) {
  const helpId = useId();
  const available = callback.url || webhook.url;
  return (
    <section
      aria-label="GitHub App addresses"
      aria-describedby={available ? helpId : undefined}
      className="flex min-w-0 flex-col gap-2"
    >
      {available ? (
        <>
          <div className="flex min-w-0 flex-col gap-3">
            {[
              { label: "Callback URL", ...callback },
              { label: "Webhook URL", ...webhook },
            ].map(({ label, url, verified }) => (
              <SettingsCopyField
                key={label}
                label={label}
                showLabel
                compactLabel={appCreated}
                status={
                  !url ? (
                    "Unavailable"
                  ) : verified ? (
                    <>
                      <CircleCheckIcon
                        aria-hidden
                        className="size-3.5 text-success-foreground"
                      />
                      Verified
                    </>
                  ) : (
                    "Waiting for verification"
                  )
                }
                {...addressCopyProps(url, copy)}
              />
            ))}
          </div>
          <p
            id={helpId}
            className="text-caption/5 tracking-normal text-muted-foreground"
          >
            {appCreated
              ? "If your workspace address changes, update both URLs in your GitHub App settings."
              : "If GitHub asks for a URL during setup, use the matching URL above."}
          </p>
        </>
      ) : (
        <div className="grid gap-1 text-caption/5 tracking-normal text-muted-foreground [&>button]:text-foreground">
          <p>Your GitHub App URLs need a public HTTPS address.</p>
          <PublicAddressGuide
            viewer={viewer}
            buttonSize="sm"
            onSetPublicAddress={onSetPublicAddress}
          />
        </div>
      )}
    </section>
  );
}
