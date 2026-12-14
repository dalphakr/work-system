import { useState } from "react";
import { useMarkdownFiles } from "./file-links";
import type { readMarkdownPicture, readProjectPicture } from "./picture";

export function MarkdownPicture({
  picture,
}: {
  picture: NonNullable<ReturnType<typeof readMarkdownPicture>>;
}) {
  return (
    <picture>
      {picture.sources.map((source, index) => (
        <source key={`${index}:${source.srcSet}`} {...source} />
      ))}
      <img
        {...picture.image}
        alt={picture.image.alt}
        loading="lazy"
        referrerPolicy="no-referrer"
      />
    </picture>
  );
}

export function ProjectPicture({
  project,
}: {
  project: NonNullable<ReturnType<typeof readProjectPicture>>;
}) {
  const files = useMarkdownFiles();
  const [selected, select] = useState("");
  if (!files?.projectPictures || !files.renderReference)
    return <code>{project.source}</code>;
  const { picture, candidates } = project;
  const candidate = candidates.find((item) => item.token === selected);
  const label = picture.image.alt;
  return (
    <>
      <picture hidden>
        {picture.sources.map((source) => (
          <source key={source.srcSet} {...source} />
        ))}
        <img
          {...picture.image}
          alt=""
          onLoad={(event) => select(event.currentTarget.currentSrc)}
          onError={() => select("")}
        />
      </picture>
      {candidate?.markdown ? (
        files.renderReference({
          kind: "image",
          target: candidate.target,
          markdown: candidate.markdown,
          label,
        })
      ) : candidate ? (
        <img
          src={candidate.target}
          alt={label}
          title={picture.image.title}
          width={picture.image.width}
          height={picture.image.height}
          referrerPolicy="no-referrer"
        />
      ) : (
        label
      )}
    </>
  );
}
