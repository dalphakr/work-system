import {
  DatabaseSettingsLoading,
  DatabaseSettingsTabHeader,
} from "@work-system/ui/screens/structured-data/database-settings-screen";
import {
  LoadErrorEmpty,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import { useEffect } from "react";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { DatabaseSettings } from "./external-database-settings";
import { useDatabases } from "./queries";

export function DatabaseReviewSettings(p: ScreenProps) {
  const list = useDatabases(p);
  const database = list.data?.rdbs.find((item) => item.name === p.location.id);
  const { setTitle, reportNotFound } = p;
  useEffect(() => {
    if (list.isSuccess && !list.isFetching) {
      if (database) setTitle(`${database.display_name} settings`);
      else reportNotFound?.();
    }
  }, [list.isSuccess, list.isFetching, database, setTitle, reportNotFound]);
  const layout = frameLayouts(useFramePlacement());
  if (list.isError)
    return (
      <LoadErrorEmpty
        message="Couldn't load database settings."
        onRetry={() => void list.refetch()}
      />
    );
  if (list.isPending)
    return (
      <DatabaseSettingsLoading
        header={
          <FrameHeader>
            <DatabaseSettingsTabHeader
              layout={layout.header}
              databaseName={p.location.id ?? "Database"}
            />
          </FrameHeader>
        }
      />
    );
  if (!database) return <NoAccessState />;
  return (
    <DatabaseSettings
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        database.id,
      ])}
      p={p}
      database={database}
    />
  );
}
