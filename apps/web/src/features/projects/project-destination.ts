import type { ScreenLocation } from "../../feature";

export function projectSettingsTitle(projectName: string) {
  return `${projectName} settings`;
}

export function projectDestination(project: {
  id: string;
  name: string;
  defaultChannelId: string | null;
}): ScreenLocation {
  return project.defaultChannelId
    ? {
        kind: "channel",
        id: project.defaultChannelId,
        title: `${project.name} | general`,
      }
    : {
        kind: "project",
        id: project.id,
        title: projectSettingsTitle(project.name),
      };
}
