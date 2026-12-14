import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";

const skills = pluginCommands.skills;
type Listing = z.output<typeof skills.output>;
const index = z.object({
  plugins: z.array(skills.output.shape.plugins.element.omit({ files: true })),
});

export type PluginSkill = {
  pluginName: string;
  name: string;
  description: string;
  /** The absolute path of the cached SKILL.md. */
  path: string;
};

// 07 AG-04: the skills/ folders of the workspace's enabled plugins, cached on
// this device by plugin and release. A release is downloaded once. Another
// active release replaces it at the next run's sync.
export class PluginSkillCache {
  private readonly dir: string;
  private readonly list: (cachedReleaseIds: string[]) => Promise<unknown>;
  private running?: Promise<PluginSkill[]>;
  constructor(
    dir: string,
    list: (cachedReleaseIds: string[]) => Promise<unknown>,
  ) {
    this.dir = dir;
    this.list = list;
  }
  /** `local.plugin.syncSkills`. Runs that start together share one sync. */
  sync() {
    this.running ??= this.refresh().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private async refresh() {
    const cached = await this.readIndex();
    const present: string[] = [];
    for (const plugin of cached)
      if (await exists(this.releaseDir(plugin.pluginId, plugin.releaseId)))
        present.push(plugin.releaseId);
    let listing: Listing;
    try {
      listing = skills.output.parse(await this.list(present));
    } catch {
      // Offline: the last synced skills stay usable for this run.
      return this.skillsOf(
        cached.filter((plugin) => present.includes(plugin.releaseId)),
      );
    }
    await mkdir(this.dir, { recursive: true });
    for (const plugin of listing.plugins)
      if (plugin.files)
        await this.store(plugin.pluginId, plugin.releaseId, plugin.files);
    const kept = listing.plugins.filter(
      (plugin) => plugin.files || present.includes(plugin.releaseId),
    );
    await this.prune(kept);
    await writeFile(
      join(this.dir, "index.json"),
      JSON.stringify({
        plugins: kept.map(({ files: _files, ...plugin }) => plugin),
      }),
    );
    return this.skillsOf(kept);
  }
  private releaseDir(pluginId: string, releaseId: string) {
    return join(this.dir, pluginId, releaseId);
  }
  private skillsOf(plugins: z.output<typeof index>["plugins"]) {
    return plugins.flatMap((plugin) =>
      plugin.skills.map((skill) => ({
        pluginName: plugin.pluginName,
        name: skill.name,
        description: skill.description,
        path: join(
          this.releaseDir(plugin.pluginId, plugin.releaseId),
          skill.path,
        ),
      })),
    );
  }
  private async readIndex() {
    try {
      return index.parse(
        JSON.parse(await readFile(join(this.dir, "index.json"), "utf8")),
      ).plugins;
    } catch {
      return [];
    }
  }
  // Writes a release into a temporary folder and renames it into place, so a
  // run never reads a half-written skill.
  private async store(
    pluginId: string,
    releaseId: string,
    files: { path: string; data: string }[],
  ) {
    const temporary = join(this.dir, `.tmp-${randomUUID()}`);
    try {
      for (const file of files) {
        const target = resolve(temporary, file.path);
        if (
          !file.path.startsWith("skills/") ||
          !target.startsWith(temporary + sep)
        )
          continue;
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, Buffer.from(file.data, "base64"));
      }
      const target = this.releaseDir(pluginId, releaseId);
      await rm(target, { recursive: true, force: true });
      await mkdir(dirname(target), { recursive: true });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  // Removes earlier releases and plugins that are no longer enabled.
  private async prune(kept: { pluginId: string; releaseId: string }[]) {
    const releases = new Map(kept.map((p) => [p.pluginId, p.releaseId]));
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const folder = join(this.dir, entry.name);
      const releaseId = releases.get(entry.name);
      if (!releaseId) {
        await rm(folder, { recursive: true, force: true });
        continue;
      }
      for (const release of await readdir(folder))
        if (release !== releaseId)
          await rm(join(folder, release), { recursive: true, force: true });
    }
  }
}

async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}
