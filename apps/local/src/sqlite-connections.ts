// SQLite connections opened for custom file views, by working copy root.
// This module has no imports so file operations can close them without a
// cycle through the plugin modules (07 CF-25).
export type SqliteConnection = { kill: () => void; closed: Promise<void> };

const open = new Map<string, Set<SqliteConnection>>();

export function trackSqliteConnection(
  root: string,
  connection: SqliteConnection,
) {
  const set = open.get(root) ?? new Set<SqliteConnection>();
  set.add(connection);
  open.set(root, set);
  return () => {
    set.delete(connection);
    if (!set.size && open.get(root) === set) open.delete(root);
  };
}

// A branch switch or a discard closes them before Git touches the file.
export async function closeSqliteConnections(root: string) {
  const connections = [...(open.get(root) ?? [])];
  for (const connection of connections) connection.kill();
  await Promise.all(connections.map((connection) => connection.closed));
}
