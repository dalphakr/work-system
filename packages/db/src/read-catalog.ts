// DQ-12. Catalog reads only. Never ask the planner to inspect client SQL.
import { createHash } from "node:crypto";
import type postgres from "postgres";

export class UnprovedRead extends Error {}
export function unproved(): never {
  throw new UnprovedRead();
}

// PostgreSQL bootstrap type OIDs: bool, integers, text, floats, character,
// temporal types, numeric, UUID, json and jsonb. Other types need their own
// coercion proof.
const safeTypes = new Set([
  16, 20, 21, 23, 25, 114, 700, 701, 1042, 1043, 1082, 1083, 1114, 1184, 1186,
  1700, 2950, 3802,
]);
export function scalar(type: number): number {
  if (!safeTypes.has(type)) unproved();
  return type;
}

const readFunctions = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "bool_and",
  "bool_or",
  "every",
  "lower",
  "upper",
  "length",
  "char_length",
  "octet_length",
  "trim",
  "btrim",
  "ltrim",
  "rtrim",
  "replace",
  "substr",
  "substring",
  "abs",
  "round",
  "ceil",
  "ceiling",
  "floor",
  "now",
  "date_trunc",
  "string_agg",
]);
const readOperators = new Set([
  "=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "||",
  "~~",
  "!~~",
  "~~*",
  "!~~*",
]);
export interface Field {
  name: string;
  type: number;
}
// pg_get_indexdef under pg_catalog, pg_temp for migrated directory sources.
const directoryIndexes = [
  "CREATE UNIQUE INDEX ws_plugin_bundled_key ON work_system_internal.ws_plugin USING btree (workspace_id, path) WHERE (source_type = 'bundled'::text)",
  "CREATE UNIQUE INDEX data_only_pull_open_issue ON work_system_internal.data_only_pull USING btree (issue_id) WHERE (state = ANY (ARRAY['draft'::text, 'open'::text]))",
  "CREATE UNIQUE INDEX ws_single_owner ON work_system_internal.ws_member USING btree (workspace_id) WHERE (role = 'owner'::text)",
  "CREATE UNIQUE INDEX channels_room_name ON work_system_internal.channels USING btree (workspace_id, COALESCE(project_id, ''::text), lower(name)) WHERE (type = ANY (ARRAY['workspace'::text, 'project'::text]))",
  "CREATE UNIQUE INDEX channels_default ON work_system_internal.channels USING btree (workspace_id, COALESCE(project_id, ''::text)) WHERE is_default",
  "CREATE UNIQUE INDEX channels_folder_main ON work_system_internal.channels USING btree (workspace_id, project_id, folder_path) WHERE ((type = 'project'::text) AND is_main AND (NOT archived))",
];
interface ProductView {
  name: string;
  definition: string;
  fields: Field[];
  tables: string[];
  children?: ProductView[];
}

// Fingerprints of pg_get_viewdef on PostgreSQL 18 after the 0700, 0800 and 0815
// migrations, deparsed under pg_catalog, pg_temp. Tables are internal only.
const verifierFields = [
  { name: "workspace_id", type: 2950 },
  { name: "member_id", type: 25 },
];
const verifierTables = ["ws_session", "ws_member", "sql_viewer_key"];
const scopedVerifierFields = [
  ...verifierFields,
  { name: "plugin_kind", type: 25 },
  { name: "channel_id", type: 25 },
];
const pluginViewer: ProductView = {
  name: "work_system_internal.verified_plugin_sql_viewer",
  definition:
    "75b8483ee049760719ce8e5a3a4d51689b444d7db2e742a2affd6338fe718657",
  fields: [
    ...verifierFields,
    ...["kind", "thread_id", "channel_id"].map((name) => ({ name, type: 25 })),
  ],
  tables: [
    ...verifierTables,
    "ws_plugin_view",
    "ws_plugin",
    "ws_plugin_release",
    "file_channels",
    "threads",
    "channels",
    "channel_members",
    "projects",
    "project_members",
    "builtin_rdb_settings",
    "builtin_rdb_members",
  ],
};
const pluginPosts: ProductView = {
  name: "work_system_internal.plugin_sql_posts",
  definition:
    "b25acc9aff58a273fbb21e74dde0ecb3c834a1f25d795879431492078ec33308",
  fields: [{ name: "id", type: 25 }],
  tables: ["threads", "channels"],
  children: [pluginViewer],
};
const memberView: ProductView = {
  name: "work_system.members",
  definition:
    "ef86bfa0c53cbe0438c636b8af8e69771848d9fed611176c817cc97a99e13fc5",
  fields: [
    { name: "id", type: 25 },
    { name: "name", type: 25 },
    { name: "email", type: 25 },
    { name: "avatar_url", type: 25 },
    { name: "role", type: 25 },
    { name: "status", type: 25 },
    { name: "created_at", type: 1184 },
  ],
  tables: ["ws_member", "ws_user"],
  children: [
    {
      name: "work_system_internal.verified_directory_viewer",
      definition:
        "73d7b6643496aff17746a5610cee3e8a7faa9a93bc0b32282e88818e17764eb7",
      fields: verifierFields,
      tables: verifierTables,
      children: [pluginViewer],
    },
  ],
};
const projectView: ProductView = {
  name: "work_system.projects",
  definition:
    "a15ae313c14b0d111356ab03228634eaa84729eef95329a76f0efd9a4d2b609a",
  fields: [
    { name: "id", type: 25 },
    { name: "identifier", type: 25 },
    { name: "name", type: 25 },
    { name: "visibility", type: 25 },
    { name: "repository", type: 25 },
    { name: "created_at", type: 1184 },
    { name: "archived_at", type: 1184 },
  ],
  tables: ["projects", "project_members", "project_lifecycle"],
  children: [
    {
      name: "work_system_internal.verified_project_viewer",
      definition:
        "1c2a4f4f81375132feba9797f38a9bad37da66ce17eb4b5a1a36c657b229a28a",
      fields: verifierFields,
      tables: verifierTables,
      children: [pluginViewer],
    },
  ],
};
const projectMembersView: ProductView = {
  name: "work_system.project_members",
  definition:
    "1f4adb18834fc144fab304174667d9c6f15afcc6a6b77b21cbd65bf105b0b450",
  fields: [
    { name: "project_id", type: 25 },
    { name: "member_id", type: 25 },
    { name: "role", type: 25 },
    { name: "joined_at", type: 1184 },
  ],
  tables: ["project_members"],
  children: [projectView],
};
const channelView: ProductView = {
  name: "work_system.channels",
  definition:
    "84555ba88e36b86b1b859f1098b36e5241ca0f1916d71d0741b221521a25cd00",
  fields: [
    { name: "id", type: 25 },
    { name: "type", type: 25 },
    { name: "name", type: 25 },
    { name: "project_id", type: 25 },
    { name: "folder_path", type: 25 },
    { name: "created_at", type: 1184 },
    { name: "archived_at", type: 1184 },
  ],
  tables: [
    "channels",
    "channel_members",
    "channel_archive_times",
    "ws_member",
    "ws_user",
    "projects",
    "project_members",
    "threads",
    "builtin_rdb_settings",
    "builtin_rdb_members",
    "external_rdb",
    "external_rdb_member",
    "external_table_channels",
  ],
  children: [
    pluginPosts,
    {
      name: "work_system_internal.verified_channel_viewer",
      definition:
        "8472593109af1ef22864eb1b026dba17d44fbcb097dd120987255dbbf7b89081",
      fields: scopedVerifierFields,
      tables: verifierTables,
      children: [pluginViewer],
    },
  ],
};
const threadFields = [
  ...[
    "id",
    "channel_id",
    "parent_id",
    "author_member_id",
    "author_agent",
    "body",
    "visibility",
  ].map((name) => ({ name, type: 25 })),
  { name: "posted_at", type: 1184 },
  { name: "updated_at", type: 1184 },
];
const threadView: ProductView = {
  name: "work_system.threads",
  definition:
    "77d021b63db705a270ec59782f733ed5e17ed06061dee04a0ded8f92af508545",
  fields: threadFields,
  tables: ["thread_body_parts"],
  children: [
    channelView,
    {
      name: "work_system_internal.readable_threads",
      definition:
        "deb0e0e0ba88477e06bce32800fe068f9ed1c123795e35b872bcfd2196951ea1",
      fields: [...threadFields, { name: "deleted", type: 16 }],
      tables: ["threads"],
      children: [
        pluginPosts,
        channelView,
        {
          name: "work_system_internal.data_review_readers",
          definition:
            "7dec2d765ecb0a424227c4476f61b65fb2f592d1fe8e752628671fbe3d6c1365",
          fields: verifierFields,
          tables: [
            "ws_member",
            "builtin_rdb_settings",
            "builtin_rdb_members",
            "external_rdb",
            "external_rdb_member",
          ],
        },
        {
          name: "work_system_internal.verified_thread_viewer",
          definition:
            "9be2bf0df2798e69194990fd927b480442b71e033a7eb06fd269c8ab428a9b87",
          fields: scopedVerifierFields,
          tables: verifierTables,
          children: [pluginViewer],
        },
      ],
    },
  ],
};
const issuePullViewer: ProductView = {
  name: "work_system_internal.verified_issue_pull_viewer",
  definition:
    "b6824a93d5326e6366846efaf10e46fd53332b96e36d9f02363c711975ef16de",
  fields: verifierFields,
  tables: verifierTables,
  children: [pluginViewer],
};
const issueView: ProductView = {
  name: "work_system.issues",
  definition:
    "f5ad68a599085a9710aab97cc5a83e5138a010c1ddb0fa0387f0419dc3f65217",
  fields: [
    ...[
      "id",
      "thread_id",
      "project_id",
      "key",
      "title",
      "status",
      "priority",
      "due_date",
      "assignee_id",
    ].map((name) => ({ name, type: 25 })),
    { name: "created_at", type: 1184 },
    { name: "completed_at", type: 1184 },
  ],
  tables: ["project_issues"],
  children: [threadView, channelView, projectView, issuePullViewer],
};
const pullView: ProductView = {
  name: "work_system.pull_requests",
  definition:
    "6752f9ed7345cd9b425b1863ca13939c991821e94188e6e2821be683fe95683c",
  fields: [
    ...["id", "thread_id", "issue_id"].map((name) => ({ name, type: 25 })),
    { name: "github_number", type: 23 },
    { name: "state", type: 25 },
    { name: "author_member_id", type: 25 },
    { name: "created_at", type: 1184 },
    { name: "merged_at", type: 1184 },
  ],
  tables: [
    "project_pull_requests",
    "project_pull_activities",
    "threads",
    "project_private_pull_drafts",
    "data_only_pull",
    "data_pull_history",
  ],
  children: [threadView, issueView, issuePullViewer],
};
const productViews = [
  memberView,
  projectView,
  projectMembersView,
  channelView,
  threadView,
  issueView,
  pullView,
];
function matchesDefinition(definition: string | null, expected: string) {
  return (
    definition !== null &&
    createHash("sha256").update(definition).digest("hex") === expected
  );
}
// FirstNormalObjectId (16384) separates bootstrap objects from installed ones.
export class ReadCatalog {
  // P-272 ⓑ. Enum types of the relations read so far. Their values compare
  // with the built-in anyenum operators.
  private readonly enums = new Set<number>();
  constructor(
    readonly conn: postgres.ISql,
    readonly path: string[],
    readonly signal?: AbortSignal,
  ) {}

  // Relations and types include the implicit temporary schema; PostgreSQL
  // does not search that schema for unqualified routines or operators.
  private namespaces(parts: string[], routines = false) {
    if (parts.length === 2 && parts[0]) return [parts[0]];
    if (parts.length !== 1) unproved();
    return routines
      ? this.path.filter((name) => !name.startsWith("pg_temp_"))
      : this.path;
  }

  // Shared by ordinary relations and the directory's underlying tables.
  // Only a directory source is eligible for the migrated index definitions.
  private unprovedIndex(directorySource: boolean) {
    return this.conn`(idx.relam>=16384
      or exists (select from unnest(i.indclass) opclass where opclass>=16384)
      or ((i.indpred is not null or i.indexprs is not null) and not case
        when ${directorySource}::boolean and i.indisunique
          and i.indisvalid and i.indisready and i.indislive
          and not exists (select from pg_depend d where d.classid='pg_class'::regclass
            and d.objid=i.indexrelid and d.refobjid>=16384
            and not (d.refclassid='pg_class'::regclass and d.refobjid=i.indrelid))
        then pg_get_indexdef(i.indexrelid) = any(${directoryIndexes}::text[])
        else false end))`;
  }

  private async proveProductView(id: number, root: ProductView) {
    const expected: ProductView[] = [];
    function visit(view: ProductView) {
      if (expected.includes(view)) return;
      expected.push(view);
      view.children?.forEach(visit);
    }
    visit(root);
    const proofs = await this.conn<
      {
        id: number;
        name: string;
        definition: string | null;
        fields: Field[];
        inputs: string[];
      }[]
    >`
      with inspected_views as (
        select v.*, n.nspname, n.nspname||'.'||v.relname as path
        from pg_class v join pg_namespace n on n.oid=v.relnamespace
        where n.nspname in ('work_system','work_system_internal') and v.relkind='v'
          and n.nspname||'.'||v.relname=any(${expected.map((v) => v.name)}::text[])
      ), inputs as (
        select r.ev_class, r.rulename, dep.oid as source_id, d.refobjsubid
        from inspected_views v join pg_rewrite r on r.ev_class=v.oid
        left join pg_depend d on d.classid='pg_rewrite'::regclass and d.objid=r.oid
        left join pg_class dep on d.refclassid='pg_class'::regclass and dep.oid=d.refobjid
      )
      select v.oid as id, v.path as name, pg_get_viewdef(v.oid) as definition,
        (select jsonb_agg(jsonb_build_object('name',a.attname,'type',a.atttypid::int) order by a.attnum)
           from pg_attribute a where a.attrelid=v.oid and a.attnum>0 and not a.attisdropped) as fields,
        array(select distinct n.nspname||'.'||dep.relname from inputs d
          join pg_class dep on dep.oid=d.source_id join pg_namespace n on n.oid=dep.relnamespace
          where d.ev_class=v.oid and dep.oid<>v.oid) as inputs
      from inspected_views v
      join pg_namespace internal on internal.nspname='work_system_internal'
      join pg_namespace product on product.nspname='work_system'
      join pg_class ledger on ledger.relnamespace=internal.oid and ledger.relname='ws_migrations'
      where ledger.relkind='r' and ledger.relowner=product.nspowner and v.relowner=ledger.relowner
        and v.relpersistence='p' and v.reloptions=array['security_barrier=true']
        and (v.relnamespace=internal.oid or has_table_privilege(v.oid,'SELECT'))
        and not exists (select from pg_attribute a join pg_type t on t.oid=a.atttypid
          where a.attrelid=v.oid and a.attnum>0 and not a.attisdropped
            and (a.atttypmod<>-1 or a.attcollation<>t.typcollation))
        and not exists(select from pg_roles role where role.rolname in ('ws_sql_reader','ws_sql_writer','ws_sql_sandbox')
          and (has_schema_privilege(role.oid,product.oid,'CREATE')
            or has_schema_privilege(role.oid,internal.oid,'USAGE,CREATE')
            or has_table_privilege(role.oid,v.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
            or has_any_column_privilege(role.oid,v.oid,'INSERT,UPDATE,REFERENCES')))
        and not exists (
          select from inputs d left join pg_class dep on dep.oid=d.source_id
          where d.ev_class=v.oid and (d.rulename<>'_RETURN' or dep.oid is null or not (
            dep.oid in (select oid from inspected_views) or (
              dep.relnamespace=internal.oid and dep.relowner=ledger.relowner and dep.relkind='r'
              and not dep.relrowsecurity and dep.relam=(select oid from pg_am where amname='heap')
              and not exists(select from pg_inherits where inhparent=dep.oid)
              and not exists(select from pg_index i join pg_class idx on idx.oid=i.indexrelid
                where i.indrelid=dep.oid and ${this.unprovedIndex(true)})
              and not exists(select from pg_attribute where attrelid=dep.oid and attgenerated='v')
              and not exists(select from pg_attribute a join pg_type t on t.oid=a.atttypid
                where a.attrelid=dep.oid and a.attnum=d.refobjsubid
                  and (t.oid>=16384 or a.attcollation<>t.typcollation))
            )
          )))
    `.signal(this.signal);
    for (const view of expected) {
      const proof = proofs.find((row) => row.name === view.name);
      const inputs = view.tables.map((name) => `work_system_internal.${name}`);
      for (const child of view.children ?? []) inputs.push(child.name);
      if (
        !proof ||
        (view === root && proof.id !== id) ||
        !matchesDefinition(proof.definition, view.definition) ||
        proof.inputs.length !== inputs.length ||
        inputs.some((name) => !proof.inputs.includes(name)) ||
        proof.fields?.length !== view.fields.length ||
        view.fields.some(
          (field, i) =>
            field.name !== proof.fields[i]?.name ||
            field.type !== proof.fields[i]?.type,
        )
      )
        unproved();
    }
    // The ALTER checker can extend its local field list. Return the catalog
    // snapshot, leaving the approved schema immutable across requests.
    return proofs.find((row) => row.id === id)?.fields ?? unproved();
  }

  async relation(parts: string[]) {
    const [row] = await this.conn<
      {
        id: number;
        kind: string;
        schema: string;
        view: string | null;
        fields: Field[];
        enums: number[];
      }[]
    >`
      select c.oid as id,c.relkind as kind,n.nspname as schema,
        array(select a.atttypid::int from pg_catalog.pg_attribute a join pg_catalog.pg_type t on t.oid=a.atttypid
          join pg_catalog.pg_namespace tn on tn.oid=t.typnamespace
          where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and t.typtype='e'
            and tn.nspname !~ '^(pg_|work_system)' and tn.nspname<>'information_schema') as enums,
        case when c.relkind='v' then pg_catalog.pg_get_viewdef(c.oid) end as view,
        coalesce((select jsonb_agg(jsonb_build_object('name',a.attname,'type',a.atttypid::int) order by a.attnum)
          from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),'[]') as fields
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid=(select r.oid from unnest(${this.namespaces(parts)}::text[]) with ordinality path(name,ord)
          join pg_namespace ns on ns.nspname=path.name join pg_class r on r.relnamespace=ns.oid
          where r.relname=${parts.at(-1) ?? ""} order by path.ord limit 1)
        and has_schema_privilege(n.oid,'USAGE')
        and n.nspname not in ('information_schema','work_system_internal','work_system_ref')
        and (n.nspname <> 'work_system' or c.relkind='v')
        and n.nspname !~ '^(pg_|work_system_)' and c.relkind in ('r','m','v')
        and pg_catalog.has_table_privilege(c.oid,'SELECT') and not c.relrowsecurity
        and not exists (select from pg_catalog.pg_inherits h where h.inhparent=c.oid)
        and not exists (select from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attgenerated='v')
        and (c.relkind='v' or c.relam=(select oid from pg_catalog.pg_am where amname='heap'))
        and not exists (select from pg_catalog.pg_index i join pg_catalog.pg_class idx on idx.oid=i.indexrelid
          where i.indrelid=c.oid and ${this.unprovedIndex(false)})
        and not exists (select from pg_catalog.pg_rewrite r join pg_catalog.pg_depend d
          on d.classid='pg_rewrite'::regclass and d.objid=r.oid
          where r.ev_class=c.oid and c.relkind='v' and d.refobjid>=16384
            and d.refclassid in ('pg_proc'::regclass,'pg_operator'::regclass,'pg_type'::regclass,'pg_cast'::regclass))
    `.signal(this.signal);
    if (!row) unproved();
    for (const type of row.enums) this.enums.add(type);
    for (const field of row.fields)
      if (!this.enums.has(field.type)) scalar(field.type);
    const directory = row.schema === "work_system";
    if (directory) {
      const root = productViews.find(
        (v) => v.name === `work_system.${parts.at(-1)}`,
      );
      if (!root) unproved();
      const fields = await this.proveProductView(row.id, root);
      return { ...row, fields, directory };
    }
    return { ...row, directory };
  }

  async cast(parts: string[], from: number) {
    const [row] = await this.conn<{ id: number }[]>`
      select t.oid as id from pg_catalog.pg_type t
      where t.oid=(select typ.oid from unnest(${this.namespaces(parts)}::text[]) with ordinality path(name,ord)
          join pg_namespace ns on ns.nspname=path.name join pg_type typ on typ.typnamespace=ns.oid
          where typ.typname=${parts.at(-1) ?? ""} order by path.ord limit 1) and t.oid<16384
        and (t.oid=${from}::oid or ${from}::oid=705 or exists (
          select from pg_catalog.pg_cast c where c.castsource=${from}::oid and c.casttarget=t.oid
          and c.oid<16384 and c.castfunc<16384))
    `.signal(this.signal);
    return scalar(row?.id ?? 0);
  }

  async call(parts: string[], args: number[]) {
    const name = parts.at(-1) ?? "";
    if (
      !readFunctions.has(name) ||
      (parts.length !== 1 && !(parts.length === 2 && parts[0] === "pg_catalog"))
    )
      unproved();
    const rows = await this.conn<
      {
        exact: boolean;
        typeConversion: boolean;
        trusted: boolean;
        preferredString: boolean;
        result: number;
        adjusted: boolean;
        variadic: number;
        signature: string;
      }[]
    >`
      select p.proargtypes=${args.join(" ")}::oidvector as exact,
        exists(select from pg_type arg where arg.oid=case
            when p.provariadic<>0 and p.pronargs=1 then p.provariadic else p.proargtypes[0] end
          and arg.typcategory='S' and arg.typispreferred) as "preferredString",
        exists(select from pg_type ty join pg_namespace ns on ns.oid=ty.typnamespace
          where ty.typname=p.proname and ns.nspname=any(${this.namespaces(parts)}::text[])) as "typeConversion",
        p.provariadic<>0 or p.pronargs<>${args.length} as adjusted,
        p.proargtypes::text as signature,p.prorettype as result,p.provariadic as variadic,
        p.oid<16384 and p.pronamespace='pg_catalog'::regnamespace and p.prokind in ('f','a')
          and p.provolatile in ('i','s') and not p.proretset and has_function_privilege(p.oid,'EXECUTE') as trusted
      from (select distinct on (proc.proargtypes) proc.*
          from unnest(${this.namespaces(parts, true)}::text[]) with ordinality path(name,ord)
          join pg_namespace ns on ns.nspname=path.name join pg_proc proc on proc.pronamespace=ns.oid
          where proc.proname=${name} order by proc.proargtypes,path.ord) p where true
        and ${args.length} >= p.pronargs-p.pronargdefaults-(p.provariadic<>0)::int
        and (${args.length}<=p.pronargs or p.provariadic<>0)
    `.signal(this.signal);
    // A defaulted or expanded variadic signature can compete before the exact-match step.
    for (const row of rows.filter((row) => row.adjusted)) {
      const fixed = row.signature.split(" ").map(Number);
      if (row.variadic) fixed.pop();
      if (args.every((type, i) => type === (fixed[i] ?? row.variadic)))
        unproved();
    }
    const exact = rows.find((row) => row.exact && !row.adjusted);
    if (exact?.trusted) return scalar(exact.result);
    // An unknown unary argument has no exact match. After the type-name
    // conversion step, PostgreSQL favors the string category and its preferred
    // type. All candidates, including untrusted and expanded ones, compete.
    if (
      args.length === 1 &&
      args[0] === 705 &&
      !rows.some((row) => row.typeConversion)
    ) {
      const preferred = rows.filter((row) => row.preferredString);
      const [candidate] = preferred;
      if (preferred.length === 1 && candidate?.trusted && !candidate.adjusted)
        return scalar(candidate.result);
    }
    if (
      !exact &&
      name === "count" &&
      args.length === 1 &&
      rows.length === 1 &&
      rows[0]?.trusted &&
      !rows[0].typeConversion &&
      rows[0].signature === "2276"
    )
      return scalar(rows[0].result);
    unproved();
  }

  async operator(parts: string[], left: number, right: number) {
    const name = parts.at(-1) ?? "";
    if (
      !readOperators.has(name) ||
      (parts.length !== 1 && !(parts.length === 2 && parts[0] === "pg_catalog"))
    )
      unproved();
    // For binary operators PostgreSQL tries the other operand's type for one unknown literal.
    const l = left === 705 && right ? right : left;
    const r = right === 705 && left ? left : right;
    if ((this.enums.has(l) || this.enums.has(r)) && l !== r) unproved();
    const anyenum = 3500;
    const [row] = await this.conn<{ result: number }[]>`
      select o.oprresult as result from (
        select op.* from unnest(${this.namespaces(parts, true)}::text[]) with ordinality path(name,ord)
        join pg_namespace ns on ns.nspname=path.name join pg_operator op on op.oprnamespace=ns.oid
        where op.oprname=${name} and op.oprleft=${this.enums.has(l) ? anyenum : l}::oid
        and op.oprright=${this.enums.has(r) ? anyenum : r}::oid
        order by path.ord limit 1) o
        where has_function_privilege(o.oprcode,'EXECUTE') and o.oprnamespace='pg_catalog'::regnamespace and o.oid<16384 and o.oprcode::oid<16384
    `.signal(this.signal);
    return scalar(row?.result ?? 0);
  }
}
