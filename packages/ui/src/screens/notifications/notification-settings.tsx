import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { BellOffIcon, CircleAlertIcon } from "lucide-react";
import { useId } from "react";

/** The account's banner setting (05 NS-04). Values follow preference.setNotificationBanner. */
export type BannerSetting = "all" | "mentions_replies_dms" | "off";

/**
 * The OS permission for banners on this device (05 NT-16).
 * - granted: banners can show
 * - desktop-denied: the app is turned off in System Settings
 */
export type BannerPermission = "granted" | "desktop-denied";

export interface NotificationSettingsProps {
  value: BannerSetting;
  /** Saves at once. On failure, restore value and pass the failed choice in saveState. */
  onValueChange?: (value: BannerSetting) => void;
  saveState?:
    | { state: "saving" }
    | { state: "error"; attemptedValue: BannerSetting };
  permission?: BannerPermission;
  onOpenSystemSettings?: () => void;
}

const bannerOptions: { value: BannerSetting; label: string }[] = [
  { value: "all", label: "All notifications" },
  {
    value: "mentions_replies_dms",
    label: "Mentions, replies, and direct messages",
  },
  { value: "off", label: "Nothing" },
];

/** The Notifications section of the settings Dialog (05 설정의 Notifications). */
export function NotificationSettings({
  value,
  onValueChange,
  saveState,
  permission = "granted",
  onOpenSystemSettings,
}: NotificationSettingsProps) {
  const id = useId();

  return (
    <div data-slot="notification-settings" className="flex flex-col gap-4">
      {permission === "desktop-denied" && (
        <Alert>
          <BellOffIcon />
          <AlertTitle>
            Banners are turned off for Work System in System Settings.
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="xs"
              className="mt-1 text-foreground"
              onClick={onOpenSystemSettings}
            >
              Open System Settings
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <FieldSet className="min-w-0 max-w-sm">
        <FieldLegend variant="label" className="mb-3">
          Show banners for
        </FieldLegend>
        <RadioGroup
          value={value}
          className="aria-busy:opacity-50"
          disabled={saveState?.state === "saving"}
          aria-busy={saveState?.state === "saving" || undefined}
          onValueChange={(next) => {
            const option = bannerOptions.find(
              (candidate) => candidate.value === next,
            );
            if (option) onValueChange?.(option.value);
          }}
        >
          {bannerOptions.map((option) => (
            <Field key={option.value} orientation="horizontal">
              <RadioGroupItem
                value={option.value}
                id={`${id}-${option.value}`}
              />
              <FieldLabel
                htmlFor={`${id}-${option.value}`}
                className="font-normal leading-5"
              >
                {option.label}
              </FieldLabel>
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
    </div>
  );
}
