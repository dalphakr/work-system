import { useQueryClient } from "@tanstack/react-query";
import { MarkdownView } from "@work-system/markdown";
import { deleteEntity, unlinkEntity } from "@work-system/protocol/entities";
import type { RdbSummary } from "@work-system/protocol/rdb";
import { resolveEditBlock } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  EntitiesScreen,
  EntityDefinitionScreen,
  type EntityLink,
} from "@work-system/ui/screens/structured-data/entity-screens";
import {
  ItemListSkeleton,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import {
  TabHeader,
  type TabHeaderProps,
} from "@work-system/ui/shell/tab-header";
import { BoxIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { LoadErrorEmpty } from "../../load-error";
import { hasProjectRuntime } from "../local/client";
import { projectKey } from "../projects/data";
import { useBranch, useBranchId, useDeviceBranches } from "./data-branch";
import type { Change } from "./device-edits";
import {
  entityChangeError,
  LinkColumnDialog,
  recordEntityChange,
} from "./entity-link-dialog";
import {
  definitionLinks,
  type Entity,
  useEntityDefinitions,
} from "./entity-links";
import { LoadErrorTab } from "./load-error-tab";
import {
  changesLocation,
  entityLocation,
  entityRowLocation,
  readEntityAddress,
  tableLocation,
} from "./location";
import { NewEntityDialog } from "./new-entity-dialog";
import { useWithPublishedStructure } from "./published-structure";
import { useDatabases } from "./queries";
import { useSchemaBranch } from "./schema-branch";
import { StructureChangeDialog } from "./structure-change-dialog";

export function EntityHeader(props: TabHeaderProps) {
  return (
    <>
      <FrameHeader>
        <TabHeader {...props} />
      </FrameHeader>
      {props.layout !== "wide" && props.actions && (
        <FrameHeaderAction>{props.actions}</FrameHeaderAction>
      )}
    </>
  );
}

function summary(entity: Entity) {
  return {
    name: entity.name,
    displayName: entity.display_name,
    keyTable: { schema: entity.key_schema, table: entity.key_table },
    keyColumns: entity.key_columns,
    linkCount: entity.links.reduce(
      (count, link) => count + link.columns.length,
      0,
    ),
    broken: entity.broken,
  };
}

function inaccessible(error: unknown) {
  return error instanceof CommandError && [403, 404].includes(error.status);
}

/** Why Entity definitions can't be changed here (08 DE-13), or undefined. */
function useEntityEditBlock(
  p: ScreenProps,
  database: RdbSummary | undefined,
  branch: DataBranch | undefined,
) {
  const device = useDeviceBranches(p);
  return resolveEditBlock({
    client: device.isSuccess ? "desktop" : "runtime-disconnected",
    database: {
      joined: !!database?.my_role,
      readOnly: !database?.can_write,
      reviewRequired: database?.require_review ?? true,
    },
    branch: branch ?? { kind: "original" },
  });
}

function useEntities(p: ScreenProps, databaseName: string | undefined) {
  const databases = useDatabases(p);
  const database = databases.data?.rdbs.find(
    (entry) => entry.name === databaseName,
  );
  const rdb = database?.id;
  const context = useSchemaBranch(p, database);
  const awaitingDevice =
    !!database?.my_role &&
    hasProjectRuntime() &&
    (context.device.isPending ||
      (context.device.isSuccess && context.snapshot.isPending));
  const entities = useEntityDefinitions(
    p,
    awaitingDevice ? undefined : rdb,
    context.id
      ? {
          branch: context.id,
          changes: context.changes,
          hash: context.snapshot.data?.hash,
        }
      : undefined,
  );
  // The Entity Dialogs also offer tables created by the Issue's open pull
  // request. Saving still sends only the device's own changes.
  const { changes } = useWithPublishedStructure(
    p,
    rdb,
    context.id,
    context.changes,
  );
  return {
    database,
    databases,
    entities,
    changes,
    denied:
      !databaseName ||
      (databases.isSuccess && !rdb) ||
      inaccessible(databases.error) ||
      inaccessible(entities.error),
  };
}

export function EntitiesList(p: ScreenProps) {
  const layout = frameLayouts(useFramePlacement());
  const { database, databases, entities, changes, denied } = useEntities(
    p,
    p.location.id,
  );
  const branchId = useBranchId(p.session);
  const { branch } = useBranch(p, branchId);
  const [creation, setCreation] = useState<string>();
  const scope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    database?.id,
    branchId,
  ]);
  const editBlock = useEntityEditBlock(p, database, branch);
  const issueKey = branch?.kind === "issue" ? branch.issueKey : undefined;
  const { reportNotFound, setTitle } = p;
  useEffect(() => {
    if (denied) reportNotFound?.();
    else if (entities.isSuccess) setTitle("Entities");
  }, [denied, entities.isSuccess, reportNotFound, setTitle]);

  if (denied) return <NoAccessState />;
  if (databases.isError)
    return (
      <LoadErrorEmpty
        message="Couldn't load databases."
        error={databases.error}
        onRetry={() => void databases.refetch()}
      />
    );
  if (!database) return <ItemListSkeleton />;
  return (
    <>
      <EntitiesScreen
        headerComponent={EntityHeader}
        layout={layout.header}
        databaseName={database.display_name}
        content={
          entities.isError
            ? { state: "error", onRetry: () => void entities.refetch() }
            : entities.isSuccess
              ? {
                  state: "ready",
                  entities: entities.data.entities.map(summary),
                }
              : { state: "loading" }
        }
        editBlock={editBlock}
        onNewEntity={() => setCreation(scope)}
        onOpenEntity={(name) =>
          p.navigate(entityLocation(database.name, name), { target: "current" })
        }
      />
      {creation === scope && !editBlock && (
        <NewEntityDialog
          key={scope}
          p={p}
          rdb={database.id}
          branch={branchId}
          changes={changes}
          close={() => setCreation(undefined)}
          recorded={() => {
            setCreation(undefined);
            p.navigate(changesLocation(database.name, issueKey ?? "original"), {
              target: "current",
            });
          }}
        />
      )}
    </>
  );
}

export function EntityDetails(p: ScreenProps) {
  const address = readEntityAddress(p.location.id);
  const layout = frameLayouts(useFramePlacement());
  const { database, databases, entities, changes, denied } = useEntities(
    p,
    address?.[0],
  );
  const entity = entities.isSuccess
    ? entities.data.entities.find((entry) => entry.name === address?.[1])
    : undefined;
  const branchId = useBranchId(p.session);
  const { branch } = useBranch(p, branchId);
  const missing = denied || (entities.isSuccess && !entity);
  const { reportNotFound, setTitle } = p;
  useEffect(() => {
    if (missing) reportNotFound?.();
    else if (entity) setTitle(entity.display_name);
  }, [entity, missing, reportNotFound, setTitle]);

  if (missing) return <NoAccessState />;
  if (database && entities.isError)
    return (
      <LoadErrorTab
        layout={layout.header}
        path={[database.display_name, "Entities"]}
        current={{
          label: entity?.display_name ?? address?.[1] ?? "Entity",
          icon: <BoxIcon />,
        }}
        message="Couldn't load the entity."
        error={entities.error}
        onRetry={() => void entities.refetch()}
      />
    );
  if (databases.isError || entities.isError)
    return (
      <LoadErrorEmpty
        message="Couldn't load the entity."
        error={databases.error ?? entities.error}
        onRetry={() =>
          void (databases.isError ? databases : entities).refetch()
        }
      />
    );
  if (!database || !entity) return <ItemListSkeleton />;
  return (
    <EntityDefinition
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        database.id,
        entity.id,
        branchId,
      ])}
      p={p}
      database={database}
      entity={entity}
      header={layout.header}
      branchId={branchId}
      branch={branch}
      changes={changes}
    />
  );
}

function EntityDefinition({
  p,
  database,
  entity,
  header,
  branchId,
  branch,
  changes,
}: {
  p: ScreenProps;
  database: RdbSummary;
  entity: Entity;
  header: TabHeaderProps["layout"];
  branchId: string;
  branch?: DataBranch;
  changes: readonly Change[];
}) {
  const [keySearch, setKeySearch] = useState("");
  const [keySearchError, setKeySearchError] = useState<string>();
  const [linking, setLinking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const unlinking = useRef(false);
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const editBlock = useEntityEditBlock(p, database, branch);
  const links = definitionLinks(entity);
  const issueKey = branch?.kind === "issue" ? branch.issueKey : undefined;

  async function showChanges() {
    await client.invalidateQueries({ queryKey: projectKey(p) });
    p.navigate(changesLocation(database.name, issueKey ?? "original"), {
      target: "current",
    });
  }

  async function removeLink(row: EntityLink) {
    const link = links.find(
      (entry) =>
        entry.source === "manual" &&
        entry.schema === row.schema &&
        entry.table === row.table &&
        entry.column === row.column,
    );
    if (!link || unlinking.current || editBlock) return;
    unlinking.current = true;
    try {
      await recordEntityChange(p, database.id, branchId, (localChanges) =>
        p.command(unlinkEntity, {
          rdb: database.id,
          branch: branchId,
          local_changes: localChanges,
          name: entity.name,
          entityId: entity.id,
          schema_name: link.schema,
          table_name: link.table,
          columns: link.columns,
        }),
      );
      await showChanges();
    } catch (cause) {
      toast?.add({
        title: entityChangeError(cause, "Couldn't remove the link."),
        type: "error",
      });
    } finally {
      unlinking.current = false;
    }
  }

  function openByKey() {
    const columns = entity.key_columns;
    const parts = columns.length === 1 ? [keySearch] : keySearch.split(",");
    if (parts.length !== columns.length) {
      setKeySearchError("Enter one value for each key column.");
      return;
    }
    let key: string[];
    try {
      key = columns.length === 1 ? parts : parts.map(decodeURIComponent);
    } catch {
      setKeySearchError("Use valid percent escapes in the key values.");
      return;
    }
    p.navigate(
      entityRowLocation({
        database: database.name,
        entity: entity.name,
        entityId: entity.id,
        key,
        branch: branch?.kind === "issue" ? branch.issueKey : undefined,
      }),
      { element: "link" },
    );
  }

  return (
    <>
      <EntityDefinitionScreen
        headerComponent={EntityHeader}
        layout={header}
        databaseName={database.display_name}
        entity={{
          ...summary(entity),
          description: entity.description ? (
            <MarkdownView source={entity.description} />
          ) : undefined,
          labelColumn: entity.label_column ?? undefined,
          synonyms: entity.synonyms,
          links: links.map(({ schema, table, column, source }) => ({
            schema,
            table,
            column,
            source,
          })),
        }}
        editBlock={editBlock}
        onDelete={() => setDeleting(true)}
        onLinkColumn={() => setLinking(true)}
        onRemoveLink={(link) => void removeLink(link)}
        keySearch={keySearch}
        keySearchError={keySearchError}
        onKeySearchChange={(value) => {
          setKeySearch(value);
          setKeySearchError(undefined);
        }}
        onOpenByKey={branch ? openByKey : undefined}
        onOpenTable={(schema, table) =>
          p.navigate(
            tableLocation(
              database.name,
              schema,
              table,
              issueKey ? { branch: issueKey } : undefined,
            ),
          )
        }
      />
      {deleting && !editBlock && (
        <StructureChangeDialog
          p={p}
          rdb={database.id}
          branch={branchId}
          title={`Delete ${entity.display_name}?`}
          description={
            branchId === "original"
              ? "Record the deletion in your local changes. The Entity definition and its manual links are removed when you apply the changes."
              : "Record the deletion in this issue’s local changes. The Entity definition and its manual links are removed when the pull request is merged."
          }
          action="Delete entity"
          destructive
          close={() => setDeleting(false)}
          saved={() => {
            setDeleting(false);
            void showChanges();
          }}
          calculate={async (local_changes) =>
            (
              await p.command(deleteEntity, {
                rdb: database.id,
                branch: branchId,
                local_changes,
                name: entity.name,
                entityId: entity.id,
              })
            ).changes
          }
        />
      )}
      {linking && !editBlock && (
        <LinkColumnDialog
          p={p}
          rdb={database.id}
          branch={branchId}
          entity={entity}
          changes={changes}
          close={() => setLinking(false)}
          recorded={() => {
            setLinking(false);
            void showChanges();
          }}
        />
      )}
    </>
  );
}
