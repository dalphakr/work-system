import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@work-system/ui/components/ui/breadcrumb";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { Separator } from "@work-system/ui/components/ui/separator";
import { BotIcon, ChevronDownIcon } from "lucide-react";
import * as React from "react";
import type { ComposerAIModel, ComposerAIModelStep } from "./composer-context";

function selectedLabel(step: ComposerAIModelStep) {
  return (
    step.options.find((item) => item.value === step.value)?.label ?? step.value
  );
}

function StepMenu({
  label,
  step,
  compact,
  onManageAgents,
}: {
  label: string;
  step: ComposerAIModelStep;
  compact?: boolean;
  onManageAgents?: () => void;
}) {
  const value = selectedLabel(step);
  return (
    <DropdownMenu modal={false}>
      {compact ? (
        <DropdownMenuTrigger
          data-slot="composer-model-choice"
          className="grid w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm font-medium hover:bg-accent focus-visible:bg-accent aria-expanded:bg-accent"
        >
          <span className="font-normal text-muted-foreground">{label}</span>
          <span className="text-right wrap-anywhere">{value}</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 text-muted-foreground"
          />
        </DropdownMenuTrigger>
      ) : (
        <DropdownMenuTrigger className="cursor-pointer rounded-sm whitespace-nowrap outline-none hover:bg-accent hover:text-accent-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-accent-foreground">
          {value}
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        side="top"
        sideOffset={compact ? 4 : 8}
        align={compact ? "end" : "start"}
        className="w-auto max-w-(--available-width) min-w-50"
        aria-label={label}
      >
        <DropdownMenuGroup>
          {!compact && <DropdownMenuLabel>{label}</DropdownMenuLabel>}
          <DropdownMenuRadioGroup
            value={step.value}
            onValueChange={step.onValueChange}
          >
            {step.options.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="wrap-anywhere"
                closeOnClick
              >
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {onManageAgents && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onManageAgents}>
              <BotIcon aria-hidden />
              Manage agents
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ComposerModelPicker({ model }: { model: ComposerAIModel }) {
  const slot = React.useRef<HTMLDivElement>(null);
  const [fit, setFit] = React.useState<"path" | "alias" | "short">("path");
  const steps = [
    { label: "Harness", step: model.harness },
    { label: "Model", step: model.model },
    ...(model.reasoningEffort
      ? [{ label: "Effort", step: model.reasoningEffort }]
      : []),
  ];
  const full = steps.map(({ step }) => selectedLabel(step)).join(" › ");
  React.useLayoutEffect(() => {
    const box = slot.current;
    const path = box?.querySelector('[data-slot="breadcrumb"]');
    const alias = box?.querySelector("[data-compact-model]");
    if (!box || !path || !alias) return;
    const measure = () => {
      const width = box.getBoundingClientRect().width;
      if (!width) return;
      // Compare both intrinsic widths, even when the rest of the pane forced
      // this picker down to "Model". Do not clone live controls or their IDs.
      box.setAttribute("data-measure-model", "");
      const pathWidth = path.getBoundingClientRect().width;
      const aliasWidth = alias.getBoundingClientRect().width;
      box.removeAttribute("data-measure-model");
      setFit(
        pathWidth <= width ? "path" : aliasWidth <= width ? "alias" : "short",
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(measure);
    resize.observe(box);
    const content = new MutationObserver(measure);
    content.observe(path, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      resize.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, []);

  return (
    <div
      ref={slot}
      data-slot="composer-model-picker"
      data-fit={fit}
      className="flex min-w-0 flex-1 items-center"
    >
      <Breadcrumb aria-label="AI model" className="w-max flex-none">
        <BreadcrumbList className="flex-nowrap gap-0.5">
          {steps.map(({ label, step }, index) => (
            <React.Fragment key={label}>
              {index > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem>
                <StepMenu
                  label={label}
                  step={step}
                  onManageAgents={model.onManageAgents}
                />
              </BreadcrumbItem>
            </React.Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      <Popover>
        <PopoverTrigger
          data-compact-model=""
          aria-label={`AI model, ${full}`}
          title={full}
          className="ml-auto inline-flex h-8 w-max flex-none items-center justify-end gap-1 rounded-sm text-sm font-medium whitespace-nowrap text-foreground hover:bg-accent focus-visible:outline-offset-2 @max-[358px]/composer:gap-0.5 @max-[358px]/composer:text-xs"
        >
          <span data-model-alias="">{selectedLabel(model.model)}</span>
          <span data-model-short="">Model</span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 text-muted-foreground @max-[358px]/composer:size-3"
          />
        </PopoverTrigger>
        <PopoverContent
          aria-label="AI model"
          side="top"
          align="end"
          sideOffset={8}
          className="max-h-(--available-height) w-65 max-w-(--available-width) gap-0.5 overflow-y-auto p-1"
        >
          {steps.map(({ label, step }) => (
            <StepMenu key={label} label={label} step={step} compact />
          ))}
          {model.onManageAgents && (
            <>
              <Separator className="my-1" />
              <Button
                variant="ghost"
                className="w-full justify-start"
                onClick={model.onManageAgents}
              >
                <BotIcon aria-hidden />
                Manage agents
              </Button>
            </>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
