import type { Editor } from "@tiptap/core";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Toggle } from "@work-system/ui/components/ui/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import {
  Bold,
  Check,
  ChevronDown,
  Code,
  Italic,
  Link2,
  MessageCircle,
  Strikethrough,
} from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import {
  getTurnIntoCommandSpecs,
  type TurnIntoCommandSpec,
} from "./block-commands";
import { BlockOptionIcon } from "./block-option-icon";
import { EditorOverlay } from "./editor-overlay";
import {
  nextToolbarItemIndex,
  type SelectionToolbarRange,
} from "./selection-toolbar";

export interface FormatToolbarMarks {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
}

export interface FormatToolbarProps {
  editor: Editor;
  range: SelectionToolbarRange;
  marks: FormatToolbarMarks;
  activeBlockId: string | null;
  onOpenLink: () => void;
  onComment?: () => void;
  onDismiss: () => void;
  toolbarRef: RefObject<HTMLDivElement | null>;
}

const toolbarItemSelector = 'button[data-toolbar-item="true"]:not([disabled])';

export function FormatToolbar({
  editor,
  range,
  marks,
  activeBlockId,
  onOpenLink,
  onComment,
  onDismiss,
  toolbarRef,
}: FormatToolbarProps) {
  const [turnIntoOpen, setTurnIntoOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const turnIntoTrigger = useRef<HTMLButtonElement>(null);
  const appliedTurnInto = useRef(false);

  const turnIntoSpecs = getTurnIntoCommandSpecs();

  function focusKeptInToolbar() {
    const active = document.activeElement;
    return Boolean(active && toolbarRef.current?.contains(active));
  }

  function runInlineToggle(action: (e: Editor) => boolean) {
    if (focusKeptInToolbar()) {
      action(editor);
    } else {
      editor.commands.focus();
      action(editor);
    }
  }

  function applyTurnInto(spec: TurnIntoCommandSpec) {
    appliedTurnInto.current = true;
    setTurnIntoOpen(false);
    spec.turnInto(editor, editor.chain().focus()).run();
  }

  function handleToolbarKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (turnIntoOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
      editor.commands.focus();
      return;
    }
    const items = Array.from(
      toolbarRef.current?.querySelectorAll<HTMLButtonElement>(
        toolbarItemSelector,
      ) ?? [],
    );
    if (!items.length) return;
    const active = document.activeElement;
    const current =
      active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
    const next = nextToolbarItemIndex(
      Math.max(current, 0),
      items.length,
      event.key,
    );
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    setFocusedIndex(next);
    items[next]?.focus();
  }

  const keepEditorFocus = (event: React.MouseEvent) => {
    event.preventDefault();
  };

  let itemCounter = 0;
  const tabIndexFor = (index: number) => (index === focusedIndex ? 0 : -1);

  const boldIndex = range.mode === "full" ? itemCounter++ : -1;
  const italicIndex = range.mode === "full" ? itemCounter++ : -1;
  const strikeIndex = range.mode === "full" ? itemCounter++ : -1;
  const codeIndex = range.mode === "full" ? itemCounter++ : -1;
  const linkIndex = range.mode === "full" ? itemCounter++ : -1;
  const turnIntoIndex = range.mode === "full" ? itemCounter++ : -1;
  const commentIndex = onComment ? itemCounter++ : -1;

  return (
    <EditorOverlay
      editor={editor}
      position={range.from}
      endPosition={range.to}
      side="top"
      align="start"
      keepOpen={turnIntoOpen}
      className="work-markdown-toolbar rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-border"
      onDismiss={() => {
        setTurnIntoOpen(false);
        onDismiss();
      }}
    >
      <TooltipProvider delay={300}>
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Text formatting"
          className="flex flex-wrap items-center gap-1"
          onKeyDown={handleToolbarKeyDown}
        >
          {range.mode === "full" && (
            <>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      data-toolbar-item="true"
                      tabIndex={tabIndexFor(boldIndex)}
                      aria-label="Bold"
                      pressed={marks.bold}
                      onFocus={() => setFocusedIndex(boldIndex)}
                      onMouseDown={keepEditorFocus}
                      onPressedChange={() =>
                        runInlineToggle((e) => e.commands.toggleBold())
                      }
                      className="size-7 px-0"
                    />
                  }
                >
                  <Bold />
                </TooltipTrigger>
                <TooltipContent>Bold (⌘B)</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      data-toolbar-item="true"
                      tabIndex={tabIndexFor(italicIndex)}
                      aria-label="Italic"
                      pressed={marks.italic}
                      onFocus={() => setFocusedIndex(italicIndex)}
                      onMouseDown={keepEditorFocus}
                      onPressedChange={() =>
                        runInlineToggle((e) => e.commands.toggleItalic())
                      }
                      className="size-7 px-0"
                    />
                  }
                >
                  <Italic />
                </TooltipTrigger>
                <TooltipContent>Italic (⌘I)</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      data-toolbar-item="true"
                      tabIndex={tabIndexFor(strikeIndex)}
                      aria-label="Strikethrough"
                      pressed={marks.strike}
                      onFocus={() => setFocusedIndex(strikeIndex)}
                      onMouseDown={keepEditorFocus}
                      onPressedChange={() =>
                        runInlineToggle((e) => e.commands.toggleStrike())
                      }
                      className="size-7 px-0"
                    />
                  }
                >
                  <Strikethrough />
                </TooltipTrigger>
                <TooltipContent>Strikethrough (⌘⇧X)</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      data-toolbar-item="true"
                      tabIndex={tabIndexFor(codeIndex)}
                      aria-label="Code"
                      pressed={marks.code}
                      onFocus={() => setFocusedIndex(codeIndex)}
                      onMouseDown={keepEditorFocus}
                      onPressedChange={() =>
                        runInlineToggle((e) => e.commands.toggleCode())
                      }
                      className="size-7 px-0"
                    />
                  }
                >
                  <Code />
                </TooltipTrigger>
                <TooltipContent>Code (⌘E)</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      data-toolbar-item="true"
                      tabIndex={tabIndexFor(linkIndex)}
                      aria-label="Link"
                      pressed={marks.link}
                      onFocus={() => setFocusedIndex(linkIndex)}
                      onMouseDown={keepEditorFocus}
                      onPressedChange={() => onOpenLink()}
                      className="size-7 px-0"
                    />
                  }
                >
                  <Link2 />
                </TooltipTrigger>
                <TooltipContent>Link (⌘⇧U)</TooltipContent>
              </Tooltip>

              <Separator orientation="vertical" className="mx-1 my-1 h-4" />

              <DropdownMenu
                open={turnIntoOpen}
                onOpenChange={(open) => {
                  if (open) appliedTurnInto.current = false;
                  setTurnIntoOpen(open);
                }}
              >
                <DropdownMenuTrigger
                  render={
                    <Button
                      ref={turnIntoTrigger}
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-toolbar-item="true"
                      tabIndex={tabIndexFor(turnIntoIndex)}
                      onFocus={() => setFocusedIndex(turnIntoIndex)}
                      onMouseDown={keepEditorFocus}
                    />
                  }
                >
                  Turn into
                  <ChevronDown className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="bottom"
                  align="start"
                  className="w-max min-w-40"
                  finalFocus={() =>
                    appliedTurnInto.current ? false : turnIntoTrigger.current
                  }
                >
                  {turnIntoSpecs.map((spec) => {
                    const active = spec.id === activeBlockId;
                    return (
                      <DropdownMenuItem
                        key={spec.id}
                        onClick={() => applyTurnInto(spec)}
                      >
                        <BlockOptionIcon id={spec.id} />
                        <span className="truncate">{spec.label}</span>
                        {active && (
                          <Check
                            className="ml-auto size-4 text-muted-foreground"
                            aria-hidden="true"
                          />
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}

          {onComment && (
            <>
              {range.mode === "full" && (
                <Separator orientation="vertical" className="mx-1 my-1 h-4" />
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-toolbar-item="true"
                data-work-system-comment-compose=""
                tabIndex={tabIndexFor(commentIndex)}
                onFocus={() => setFocusedIndex(commentIndex)}
                onMouseDown={keepEditorFocus}
                onClick={onComment}
              >
                <MessageCircle />
                Comment
              </Button>
            </>
          )}
        </div>
      </TooltipProvider>
    </EditorOverlay>
  );
}
