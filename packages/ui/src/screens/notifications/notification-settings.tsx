import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import {
  Field,
  FieldLegend,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import { Label } from "@work-system/ui/components/ui/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { Separator } from "@work-system/ui/components/ui/separator";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { ChevronRightIcon, CircleAlertIcon } from "lucide-react";
import { type ReactNode, type RefObject, useId } from "react";
import { DeviceSettings, type DeviceSettingsProps } from "./device-settings";
import { description, row } from "./settings-row";

export type BannerSetting = "all" | "mentions_replies_dms" | "off";

export interface NotificationSettingsProps {
  value: BannerSetting;
  onValueChange?: (value: BannerSetting) => void;
  saveState?:
    | { state: "saving" }
    | { state: "error"; attemptedValue: BannerSetting };
  conversations?: {
    summary: ReactNode;
    trigger: RefObject<HTMLButtonElement | null>;
    onOpenConversations: () => void;
  };
  device?: DeviceSettingsProps;
}

const bannerOptions: { value: BannerSetting; label: string }[] = [
  { value: "all", label: "All notifications" },
  {
    value: "mentions_replies_dms",
    label: "Mentions, replies, and direct messages",
  },
  { value: "off", label: "Nothing" },
];

export function NotificationSettings({
  value,
  onValueChange,
  saveState,
  conversations,
  device,
}: NotificationSettingsProps) {
  const id = useId();
  const saving = saveState?.state === "saving";

  return (
    <div
      data-slot="notification-settings"
      className="flex min-w-0 flex-col gap-5 text-sm"
    >
      <section className="flex flex-col gap-4">
        <FieldSet className="min-w-0">
          <FieldLegend id={id} className="mb-3">
            Show banners for
          </FieldLegend>
          <RadioGroup
            aria-labelledby={id}
            value={value}
            className="gap-0 divide-y overflow-hidden rounded-lg border bg-card aria-busy:opacity-50"
            disabled={saving}
            aria-busy={saving || undefined}
            onValueChange={(next) => {
              const option = bannerOptions.find(
                (candidate) => candidate.value === next,
              );
              if (option) onValueChange?.(option.value);
            }}
          >
            {bannerOptions.map((option) => (
              <Field
                key={option.value}
                orientation="horizontal"
                className="relative has-focus-visible:bg-muted not-has-data-disabled:hover:bg-muted/50"
              >
                <Label
                  htmlFor={`${id}-${option.value}`}
                  className={`${row} w-full font-normal leading-5 wrap-anywhere ${saving ? "" : "cursor-pointer"}`}
                >
                  <span className="min-w-0 flex-1">{option.label}</span>
                  <RadioGroupItem
                    id={`${id}-${option.value}`}
                    value={option.value}
                  />
                </Label>
              </Field>
            ))}
          </RadioGroup>
        </FieldSet>
        {saveState?.state === "error" && (
          <Alert variant="destructive">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>Couldn't save notification settings.</AlertTitle>
            <RetryButton
              className="col-start-2 mt-2 justify-self-start text-foreground"
              size="sm"
              onClick={() => onValueChange?.(saveState.attemptedValue)}
            />
          </Alert>
        )}
      </section>
      {conversations && (
        <>
          <Separator />
          <section
            aria-labelledby={`${id}-conversations`}
            className="flex flex-col gap-3"
          >
            <div className="flex flex-col gap-1">
              <h3 id={`${id}-conversations`} className="text-base font-medium">
                Channels and direct messages
              </h3>
              <p className={description}>
                Channels default to Mentions. Direct messages default to On.
              </p>
            </div>
            <button
              type="button"
              ref={conversations.trigger}
              aria-labelledby={`${id}-choose`}
              aria-describedby={`${id}-summary`}
              className={`${row} w-full rounded-lg border bg-card text-left outline-none hover:bg-muted/50 focus-visible:border-ring focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring`}
              onClick={conversations.onOpenConversations}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span id={`${id}-choose`}>Choose for each conversation</span>
                <span id={`${id}-summary`} className={description}>
                  {conversations.summary}
                </span>
              </span>
              <ChevronRightIcon
                aria-hidden
                className="size-4 text-muted-foreground"
              />
            </button>
          </section>
        </>
      )}
      {device && (
        <>
          <Separator />
          <DeviceSettings {...device} />
        </>
      )}
    </div>
  );
}
