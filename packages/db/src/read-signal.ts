import type postgres from "postgres";

// Only live read leases are registered. Rollback and session reset must finish
// even after the client has cancelled its queries.
export const readSignals = new WeakMap<postgres.ISql, AbortSignal>();

// Distinguishes external DBA enrollments even when a restored database reuses an xid.
export const readGenerations = new WeakMap<postgres.ISql, string>();
