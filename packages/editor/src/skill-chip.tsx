import { Node } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  type NodeViewProps,
  NodeViewWrapper,
  ReactNodeViewRenderer,
} from "@tiptap/react";
import { MarkdownSkillChip } from "@work-system/markdown";
import {
  skillReference,
  skillReferenceUrl,
} from "@work-system/markdown/syntax";
import type { ComposerHarnessSkillInput } from "@work-system/ui/patterns/composer/composer-harness-menu";

function isSlash(value: unknown): value is `/${string}` {
  return typeof value === "string" && /^\/\S+$/u.test(value);
}

function skillOf(node: ProseMirrorNode): ComposerHarnessSkillInput | undefined {
  const { name, path, slash } = node.attrs;
  if (typeof name !== "string" || !name) return;
  if (typeof path === "string" && path) return { type: "skill", name, path };
  if (isSlash(slash)) return { type: "skill", name, slash };
}

export function composerSkills(doc: ProseMirrorNode) {
  const skills: ComposerHarnessSkillInput[] = [];
  doc.descendants((node) => {
    if (node.type.name !== "composerSkill") return;
    const skill = skillOf(node);
    if (skill) skills.push(skill);
  });
  return skills;
}

function SkillView({ node, editor, getPos }: NodeViewProps) {
  const name: unknown = node.attrs.name;
  function remove() {
    const from = getPos();
    if (from === undefined) return;
    editor
      .chain()
      .command(({ tr }) => {
        closeHistory(tr);
        return true;
      })
      .deleteRange({ from, to: from + node.nodeSize })
      .run();
  }
  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      {typeof name === "string" && name && (
        <MarkdownSkillChip name={name} onRemove={remove} />
      )}
    </NodeViewWrapper>
  );
}

export const ComposerSkill = Node.create({
  name: "composerSkill",
  group: "inline",
  inline: true,
  atom: true,
  marks: "",
  addAttributes() {
    return {
      name: { default: "", rendered: false },
      harness: { default: null, rendered: false },
      path: { default: null, rendered: false },
      slash: { default: null, rendered: false },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(SkillView);
  },
  parseHTML() {
    return [
      {
        tag: "span[data-skill-reference]",
        getAttrs: (element) =>
          skillReference(
            element.getAttribute("data-skill-reference") ?? undefined,
          ) ?? false,
      },
    ];
  },
  renderHTML({ node }) {
    const { harness, name } = node.attrs;
    if (
      typeof name === "string" &&
      (harness === "codex" || harness === "claude" || harness === "work-system")
    ) {
      return [
        "span",
        { "data-skill-reference": skillReferenceUrl({ harness, name }) },
        name,
      ];
    }
    return ["span", {}, ""];
  },
  renderText({ node }) {
    const name: unknown = node.attrs.name;
    return typeof name === "string" ? name : "";
  },
});
