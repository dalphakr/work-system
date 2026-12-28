import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@work-system/db/connection";
import { sql } from "drizzle-orm";
import { websocketHeartbeatMs } from "../src/realtime.ts";

const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

async function collectEnvVars(rootDir) {
  const names = new Set();
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (/\.(?:ts|mts|js|mjs)$/.test(entry.name)) {
        if (/\.(?:test|integration|fixture)\./.test(entry.name)) continue;
        const text = await readFile(full, "utf8");
        for (const match of text.matchAll(
          /\bprocess\.env\.([A-Z][A-Z0-9_]*)\b/g,
        )) {
          names.add(match[1]);
        }
      }
    }
  }
  await walk(rootDir);
  return names;
}

test("Fargate CloudFormation template satisfies P-212 invariants, parameter defaults, and server env-var contract", async () => {
  const templatePath = join(repo, "ops/aws/work-system-fargate.yaml");
  const templateStat = await stat(templatePath);
  assert.ok(
    templateStat.size <= 51200,
    `CloudFormation template (${templateStat.size} bytes) exceeds 51,200-byte direct CLI limit.`,
  );

  // Extract env vars actually read by server and db source code so the template
  // cannot drift from real server runtime variables.
  const serverEnvVars = await collectEnvVars(join(repo, "apps/server/src"));
  const dbEnvVars = await collectEnvVars(join(repo, "packages/db/src"));
  // Standard Node / postgres.js (libpq) environment variables consumed by the server runtime.
  const knownRuntimeEnvVars = new Set([
    ...serverEnvVars,
    ...dbEnvVars,
    "NODE_ENV",
    "PGUSER",
    "PGPASSWORD",
  ]);

  const verificationScript = `
import json, os, re, yaml

class CfnLoader(yaml.SafeLoader):
    pass

for tag in ["!Ref","!Sub","!GetAtt","!If","!Not","!Equals","!And","!Or","!Condition","!Select","!GetAZs","!Cidr","!Join","!Split","!Base64"]:
    CfnLoader.add_constructor(tag, lambda l, n, t=tag: {t: l.construct_scalar(n) if isinstance(n, yaml.ScalarNode) else l.construct_sequence(n) if isinstance(n, yaml.SequenceNode) else l.construct_mapping(n)})

repo = os.environ["REPO_ROOT"]
with open(os.path.join(repo, "ops/aws/work-system-fargate.yaml"), "r", encoding="utf-8") as f:
    raw_template = f.read()
    doc = yaml.load(raw_template, Loader=CfnLoader)

assert not re.search(r"\\bpl-[0-9a-f]{8,}\\b", raw_template), "Prefix list IDs differ by region and must not be hardcoded in template"

assert doc["AWSTemplateFormatVersion"] == "2010-09-09"
params = doc["Parameters"]
conditions = doc["Conditions"]
resources = doc["Resources"]
outputs = doc["Outputs"]

# 1. Parameter contract parity with #1446 (EC2) + Fargate/RDS parameters + default validation.
for required_param in [
    "TaskCpu", "TaskMemory", "VpcCidr",
    "DomainName", "HostedZoneId", "CertificateArn",
    "ServerImageRepository", "ServerImageTag", "RegistryAuthSecretArn", "DesktopDownloadUrl",
    "DbInstanceClass", "DbEngineVersion", "DatabaseName",
    "DbAllocatedStorageGb", "DbBackupRetentionDays", "DbMultiAz", "DbSnapshotIdentifier",
    "ServerSecretsArn", "SmtpFrom", "SqlSandboxPasswordArn",
    "AnchorCleanupPasswordArn", "ExistingDataFileSystemId",
]:
    assert required_param in params, f"Missing parameter {required_param}"

assert not [k for k, v in params.items() if v.get("NoEcho")], "Secrets must come from Secrets Manager, not NoEcho parameters"
assert params["ServerImageRepository"]["Default"].startswith("ghcr.io/"), "ServerImageRepository must default to ghcr.io"

# The image tag is the release being deployed: no mutable default, and latest is rejected
# so task replacement and circuit breaker rollback start the same image (P-212).
assert "Default" not in params["ServerImageTag"]
assert not re.match(params["ServerImageTag"]["AllowedPattern"], "")
tag_rule = doc["Rules"]["PinnedServerImage"]["Assertions"][0]["Assert"]
assert tag_rule == {"!Not": [{"!Equals": [{"!Ref": "ServerImageTag"}, "latest"]}]}

for name, spec in params.items():
    if name == "ServerImageTag":
        continue
    assert "Default" in spec, f"Parameter {name} must have a default for 1-click deployment"
    default = spec["Default"]
    if "AllowedValues" in spec:
        assert default in spec["AllowedValues"], f"Default {default!r} for {name} not in AllowedValues"
    if "AllowedPattern" in spec:
        assert re.match(spec["AllowedPattern"], str(default)), f"Default {default!r} for {name} fails AllowedPattern"
    if "MinValue" in spec:
        assert default >= spec["MinValue"], f"Default {default!r} for {name} below MinValue"
    if "MaxValue" in spec:
        assert default <= spec["MaxValue"], f"Default {default!r} for {name} above MaxValue"

# Verify all !Ref and !Condition targets resolve cleanly.
pseudo = {"AWS::AccountId", "AWS::NoValue", "AWS::Partition", "AWS::Region", "AWS::StackId", "AWS::StackName", "AWS::URLSuffix"}
valid_refs = set(params.keys()) | set(resources.keys()) | pseudo

def walk_refs(node):
    if isinstance(node, dict):
        for k, v in node.items():
            if k == "!Ref":
                assert v in valid_refs, f"Unresolved !Ref {v}"
            elif k == "!Condition":
                assert v in conditions, f"Unresolved !Condition {v}"
            elif k == "!If":
                assert isinstance(v, list) and len(v) == 3 and v[0] in conditions, f"Invalid !If {v}"
                walk_refs(v[1])
                walk_refs(v[2])
            elif k == "!GetAtt":
                target = v.split(".")[0] if isinstance(v, str) else v[0]
                assert target in resources, f"Unresolved !GetAtt {v}"
            else:
                walk_refs(v)
    elif isinstance(node, list):
        for item in node:
            walk_refs(item)

walk_refs(doc["Rules"])
walk_refs(conditions)
walk_refs(resources)
walk_refs(outputs)

# 2. Cost-minimized VPC topology: zero NAT Gateways, private subnets isolated, tight Security Groups.
assert not [k for k, r in resources.items() if r["Type"] == "AWS::EC2::NatGateway"], "Default topology must not create NAT Gateways"
priv_routes = [k for k, r in resources.items() if r["Type"] == "AWS::EC2::Route" and r["Properties"].get("RouteTableId") == {"!Ref": "PrivateRouteTable"}]
assert not priv_routes, "PrivateRouteTable must stay isolated with no internet route"

# ALB port 80 ingress must use com.amazonaws.global.cloudfront.origin-facing in CloudFront mode (no 0.0.0.0/0),
# while keeping 0.0.0.0/0 on 80 and 443 in custom domain mode.
for cr_res in ["CloudFrontPrefixListRole", "CloudFrontPrefixListFunction", "CloudFrontPrefixList"]:
    assert cr_res in resources, f"Missing {cr_res}"
    assert resources[cr_res].get("Condition") == "UseCloudFront", f"{cr_res} must only exist in CloudFront mode"

pl_fn_code = resources["CloudFrontPrefixListFunction"]["Properties"]["Code"]["ZipFile"]
assert "com.amazonaws.global.cloudfront.origin-facing" in pl_fn_code
assert "\\nimport cfnresponse\\n" in ("\\n" + pl_fn_code + "\\n"), "Inline Lambda must have standalone import cfnresponse"
assert "describe_managed_prefix_lists" in pl_fn_code

import sys, types
sent_calls = []
fake_cfnresponse = types.ModuleType("cfnresponse")
fake_cfnresponse.SUCCESS = "SUCCESS"
fake_cfnresponse.FAILED = "FAILED"
fake_cfnresponse.send = lambda e, c, status, data, pid=None, noEcho=False: sent_calls.append((status, data, pid))
fake_boto3 = types.ModuleType("boto3")
lookup_lists = [{"PrefixListId": "pl-3b927c52"}]
class FakeEc2:
    def describe_managed_prefix_lists(self, Filters):
        assert Filters == [{"Name": "prefix-list-name", "Values": ["com.amazonaws.global.cloudfront.origin-facing"]}]
        return {"PrefixLists": lookup_lists}
fake_boto3.client = lambda svc: FakeEc2() if svc == "ec2" else (_ for _ in ()).throw(AssertionError(svc))
prev_boto3, prev_cfn = sys.modules.get("boto3"), sys.modules.get("cfnresponse")
sys.modules["boto3"] = fake_boto3
sys.modules["cfnresponse"] = fake_cfnresponse
try:
    ns = {}
    exec(pl_fn_code, ns)
    ns["handler"]({"RequestType": "Create"}, None)
    assert sent_calls[-1] == ("SUCCESS", {"PrefixListId": "pl-3b927c52"}, "pl-3b927c52")
    ns["handler"]({"RequestType": "Delete", "PhysicalResourceId": "pl-3b927c52"}, None)
    assert sent_calls[-1] == ("SUCCESS", {}, "pl-3b927c52")
    lookup_lists = []
    ns["handler"]({"RequestType": "Create"}, None)
    assert sent_calls[-1][0] == "FAILED"
finally:
    if prev_boto3 is None: sys.modules.pop("boto3", None)
    else: sys.modules["boto3"] = prev_boto3
    if prev_cfn is None: sys.modules.pop("cfnresponse", None)
    else: sys.modules["cfnresponse"] = prev_cfn

alb_sg_ingress = resources["AlbSecurityGroup"]["Properties"].get("SecurityGroupIngress", [])
def eval_alb_rules(has_custom_domain):
    conds = {"HasCustomDomain": has_custom_domain, "UseCloudFront": not has_custom_domain}
    rules = []
    for item in alb_sg_ingress:
        if "!If" in item:
            c, t_val, f_val = item["!If"]
            chosen = t_val if conds[c] else f_val
            if chosen != {"!Ref": "AWS::NoValue"}:
                rules.append(chosen)
        else:
            rules.append(item)
    for r in resources.values():
        if r["Type"] == "AWS::EC2::SecurityGroupIngress" and r["Properties"].get("GroupId") == {"!Ref": "AlbSecurityGroup"}:
            cond = r.get("Condition")
            if cond is None or conds.get(cond, False):
                rules.append(r["Properties"])
    return rules

cf_alb_rules = eval_alb_rules(False)
assert len(cf_alb_rules) == 1, f"Expected single prefix-list rule on AlbSecurityGroup in CloudFront mode, got {cf_alb_rules}"
assert cf_alb_rules[0]["FromPort"] == 80 and cf_alb_rules[0]["ToPort"] == 80
assert cf_alb_rules[0].get("SourcePrefixListId") == {"!GetAtt": "CloudFrontPrefixList.PrefixListId"}
assert "CidrIp" not in cf_alb_rules[0], "CloudFront mode ALB port 80 must not allow 0.0.0.0/0"

domain_alb_rules = eval_alb_rules(True)
domain_alb_80 = [r for r in domain_alb_rules if r.get("FromPort") == 80 and r.get("ToPort") == 80]
domain_alb_443 = [r for r in domain_alb_rules if r.get("FromPort") == 443 and r.get("ToPort") == 443]
assert len(domain_alb_80) == 1 and domain_alb_80[0].get("CidrIp") == "0.0.0.0/0"
assert len(domain_alb_443) == 1 and domain_alb_443[0].get("CidrIp") == "0.0.0.0/0"

task_ingress = resources["TaskSecurityGroup"]["Properties"]["SecurityGroupIngress"]
assert len(task_ingress) == 1
assert task_ingress[0]["FromPort"] == 3000 and task_ingress[0]["ToPort"] == 3000
assert task_ingress[0]["SourceSecurityGroupId"] == {"!Ref": "AlbSecurityGroup"}
assert "CidrIp" not in task_ingress[0]

db_ingress = resources["DbSecurityGroup"]["Properties"]["SecurityGroupIngress"]
assert len(db_ingress) == 1
assert db_ingress[0]["FromPort"] == 5432 and db_ingress[0]["ToPort"] == 5432
assert db_ingress[0]["SourceSecurityGroupId"] == {"!Ref": "TaskSecurityGroup"}

efs_ingress = resources["EfsSecurityGroup"]["Properties"]["SecurityGroupIngress"]
assert len(efs_ingress) == 1
assert efs_ingress[0]["FromPort"] == 2049 and efs_ingress[0]["ToPort"] == 2049
assert efs_ingress[0]["SourceSecurityGroupId"] == {"!Ref": "TaskSecurityGroup"}

# 3. Persistent storage policies: RDS (Snapshot) + EFS (Retain, AccessPoint 1000:1000, TLS, BackupPolicy).
db = resources["Database"]
assert db["DeletionPolicy"] == "Snapshot"
assert db["UpdateReplacePolicy"] == "Snapshot"
db_props = db["Properties"]
assert db_props["Engine"] == "postgres"
assert db_props["PubliclyAccessible"] is False
assert db_props["StorageEncrypted"] is True
# RDS-managed master secrets rotate every 7 days, but ECS injects PGPASSWORD only at task
# start, so the stack owns an unrotated secret and passes it by dynamic reference.
assert "ManageMasterUserPassword" not in db_props
assert not [k for k, r in resources.items() if r["Type"] == "AWS::SecretsManager::RotationSchedule"]
db_secret = resources["DatabaseSecret"]
assert db_secret["Type"] == "AWS::SecretsManager::Secret"
assert db_secret["Properties"]["GenerateSecretString"]["GenerateStringKey"] == "password"
password_if = db_props["MasterUserPassword"]["!If"]
assert password_if[0] == "HasDbSnapshot" and password_if[1] == {"!Ref": "AWS::NoValue"}
assert password_if[2] == {"!Sub": "{{resolve:secretsmanager:" + "$" + "{DatabaseSecret}:SecretString:password}}"}

efs = resources["DataFileSystem"]
assert efs["DeletionPolicy"] == "Retain"
assert efs["UpdateReplacePolicy"] == "Retain"
assert efs["Properties"]["Encrypted"] is True
assert efs["Properties"]["BackupPolicy"]["Status"] == "ENABLED"

ap = resources["DataAccessPoint"]["Properties"]
assert ap["PosixUser"] == {"Uid": "1000", "Gid": "1000"}
assert ap["RootDirectory"]["Path"] == "/server-data"
assert ap["RootDirectory"]["CreationInfo"]["OwnerUid"] == "1000"
assert ap["RootDirectory"]["CreationInfo"]["OwnerGid"] == "1000"

# 4. ALB + CloudFront + WebSocket tuning.
alb_attrs = {a["Key"]: a["Value"] for a in resources["LoadBalancer"]["Properties"]["LoadBalancerAttributes"]}
assert alb_attrs["idle_timeout.timeout_seconds"] == "3600"

tg_props = resources["ServerTargetGroup"]["Properties"]
assert tg_props["HealthCheckPath"] == "/healthz"
assert tg_props["Matcher"]["HttpCode"] == "200"
tg_attrs = {a["Key"]: a["Value"] for a in tg_props["TargetGroupAttributes"]}
assert tg_attrs["deregistration_delay.timeout_seconds"] == "30"

guard_secret = resources["OriginGuardSecret"]
assert guard_secret["Type"] == "AWS::SecretsManager::Secret"
assert guard_secret.get("Condition") == "UseCloudFront"
guard_gen = guard_secret["Properties"]["GenerateSecretString"]
assert guard_gen["GenerateStringKey"] == "guard"
assert guard_gen["PasswordLength"] >= 32
assert guard_gen["ExcludePunctuation"] is True

cf = resources["CloudFrontDistribution"]["Properties"]["DistributionConfig"]
assert cf["DefaultCacheBehavior"]["CachePolicyId"] == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
# AllViewerAndCloudFrontHeaders-2022-06: viewer Host plus CloudFront-Viewer-Address.
assert cf["DefaultCacheBehavior"]["OriginRequestPolicyId"] == "33f36d7e-f396-46d9-90e0-52428a34d9dc"
assert cf["Origins"][0]["CustomOriginConfig"]["OriginReadTimeout"] == 60
cf_guard = cf["Origins"][0]["OriginCustomHeaders"][0]
assert cf_guard["HeaderName"] == "X-Work-System-Origin-Guard"
assert "AWS::StackId" not in json.dumps(cf_guard["HeaderValue"]), "Origin guard must not use AWS::StackId"
assert cf_guard["HeaderValue"] == {"!Sub": "{{resolve:secretsmanager:" + "$" + "{OriginGuardSecret}:SecretString:guard}}"}
alb_rule = resources["AlbCloudFrontRule"]["Properties"]["Conditions"][0]["HttpHeaderConfig"]
assert alb_rule["HttpHeaderName"] == "X-Work-System-Origin-Guard"
assert alb_rule["Values"] == [cf_guard["HeaderValue"]]

# 5. ECS TaskDefinition security, fixed uid/gid, EFS IAM+TLS, and env/secrets audit.
td = resources["ServerTaskDefinition"]["Properties"]
# Restore reuses a retained EFS so auth.secret and the data folder stay paired with the DB snapshot.
reused_fs = {'!If': ['ReuseDataFileSystem', {'!Ref': 'ExistingDataFileSystemId'}, {'!Ref': 'DataFileSystem'}]}
assert resources["DataFileSystem"]["Condition"] == "CreateDataFileSystem"
assert params["ExistingDataFileSystemId"]["Default"] == ""
assert td["Volumes"][0]["EFSVolumeConfiguration"]["FilesystemId"] == reused_fs
for mount in ["EfsMountTargetA", "EfsMountTargetB", "DataAccessPoint"]:
    assert resources[mount]["Properties"]["FileSystemId"] == reused_fs
assert outputs["EfsFileSystemId"]["Value"] == reused_fs
assert td["Volumes"][0]["EFSVolumeConfiguration"]["TransitEncryption"] == "ENABLED"
assert td["Volumes"][0]["EFSVolumeConfiguration"]["AuthorizationConfig"]["IAM"] == "ENABLED"
containers = {c["Name"]: c for c in td["ContainerDefinitions"]}
assert list(containers) == ["database-guard", "server"]
# RDS has no superuser, so a non-essential init container installs the DDL guard before the server.
guard = containers["database-guard"]
assert guard["Essential"] is False
assert guard["User"] == "1000:1000"
assert guard["LinuxParameters"]["Capabilities"]["Drop"] == ["ALL"]
assert "sql/release-guard.sql" in guard["Command"][0]
assert "sql/user-sql-roles.sql" in guard["Command"][0]
# Existing DBs also receive reader/writer membership with SET TRUE for original writes and P-279 row tracking.
assert "grant ws_sql_reader, ws_sql_writer to" in guard["Command"][0]
assert "with inherit true, set true" in guard["Command"][0]
assert "sql/original-row-tracking.sql" in guard["Command"][0]
assert "invalidate_original_rows()" in guard["Command"][0]
container = containers["server"]
assert container["DependsOn"] == [{"ContainerName": "database-guard", "Condition": "SUCCESS"}]
assert container["User"] == "1000:1000"
assert container["LinuxParameters"]["Capabilities"]["Drop"] == ["ALL"]
assert container["StopTimeout"] == 30
assert container["MountPoints"] == [{"SourceVolume": "work-system-data", "ContainerPath": "/data", "ReadOnly": False}]

env_entries = {}
for item in container["Environment"]:
    if "!If" in item:
        entry = item["!If"][1]
    else:
        entry = item
    env_entries[entry["Name"]] = entry["Value"]

assert params["DesktopDownloadUrl"]["Default"] == ""
assert env_entries["WORK_SYSTEM_DESKTOP_DOWNLOAD_URL"] == {"!Ref": "DesktopDownloadUrl"}

secret_entries = {}
for item in container["Secrets"]:
    if "!If" in item:
        entry = item["!If"][1]
    else:
        entry = item
    secret_entries[entry["Name"]] = entry["ValueFrom"]

# The CloudFront edge address ends X-Forwarded-For, so only CloudFront mode trusts the viewer header.
viewer_env = [item["!If"] for item in container["Environment"] if "!If" in item and item["!If"][1]["Name"] == "WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS"]
assert viewer_env == [["UseCloudFront", {"Name": "WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS", "Value": "true"}, {"!Ref": "AWS::NoValue"}]]
for item in container["Secrets"]:
    entry = item["!If"][1] if "!If" in item else item
    if entry["Name"] in ("PGUSER", "PGPASSWORD"):
        assert entry["ValueFrom"]["!Sub"].startswith("$" + "{DatabaseSecret}:")

# No secret credential may live in plaintext Environment.
db_url_sub = env_entries["DATABASE_URL"]["!Sub"]
assert "@" not in db_url_sub, f"DATABASE_URL in Environment must not contain credentials: {db_url_sub}"
assert "sslmode=require" in db_url_sub
assert "PGUSER" in secret_entries and "PGPASSWORD" in secret_entries and "SMTP_URL" in secret_entries
assert "SMTP_URL" not in env_entries and "PGPASSWORD" not in env_entries
assert params["SqlSandboxPasswordArn"]["Default"] == ""
assert "WORK_SYSTEM_SQL_SANDBOX_PASSWORD" not in env_entries
assert {"!If": ["HasSqlSandboxPassword", {"Name": "WORK_SYSTEM_SQL_SANDBOX_PASSWORD", "ValueFrom": {"!Ref": "SqlSandboxPasswordArn"}}, {"!Ref": "AWS::NoValue"}]} in container["Secrets"]
# The guard creates ws_anchor_cleanup and the server opens the reference cleanup worker with the same secret.
anchor_secret = {"!If": ["HasAnchorCleanupPassword", {"Name": "WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD", "ValueFrom": {"!Ref": "AnchorCleanupPasswordArn"}}, {"!Ref": "AWS::NoValue"}]}
assert params["AnchorCleanupPasswordArn"]["Default"] == ""
assert "WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD" not in env_entries
assert anchor_secret in container["Secrets"] and anchor_secret in guard["Secrets"]
assert "sql/reference-cleanup-role.sql" in guard["Command"][0]
assert "cleanup_next_reference_anchor()" in guard["Command"][0]

# Server-run plugin OCI env vars must remain unset on Fargate (P-212 criterion 5).
for forbidden in [
    "WORK_SYSTEM_PLUGIN_OCI",
    "WORK_SYSTEM_PLUGIN_IMAGE",
    "WORK_SYSTEM_PLUGIN_OCI_NETWORK",
    "WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK",
    "WORK_SYSTEM_BROWSER_CLIENT",
]:
    assert forbidden not in env_entries and forbidden not in secret_entries, f"Unexpected env var in Fargate task: {forbidden}"

# 6. ECS Service stop-then-start deployment & circuit breaker rollback.
for svc_name in ["ServerServiceCloudFront", "ServerServiceCustomDomain"]:
    svc = resources[svc_name]
    assert "EfsMountTargetA" in svc["DependsOn"] and "EfsMountTargetB" in svc["DependsOn"]
    props = svc["Properties"]
    assert props["DesiredCount"] == 1
    assert props["HealthCheckGracePeriodSeconds"] >= 60
    dep = props["DeploymentConfiguration"]
    assert dep["MinimumHealthyPercent"] == 0
    assert dep["MaximumPercent"] == 100
    assert dep["DeploymentCircuitBreaker"] == {"Enable": True, "Rollback": True}
    assert props["NetworkConfiguration"]["AwsvpcConfiguration"]["AssignPublicIp"] == "ENABLED"

# 7. IAM least privilege.
exec_stmts = resources["TaskExecutionRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
secret_stmts = [s for s in exec_stmts if "secretsmanager:GetSecretValue" in s["Action"]]
assert len(secret_stmts) == 1
assert "*" not in secret_stmts[0]["Resource"]
assert {"!If": ["HasSqlSandboxPassword", {"!Ref": "SqlSandboxPasswordArn"}, {"!Ref": "AWS::NoValue"}]} in secret_stmts[0]["Resource"]

task_stmts = resources["TaskRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
for s in task_stmts:
    for act in (s["Action"] if isinstance(s["Action"], list) else [s["Action"]]):
        assert not act.startswith("secretsmanager:"), "TaskRole must not have Secrets Manager access"

# 8. Outputs parity.
for out_key in [
    "WorkspaceUrl", "HttpsMode", "AlbDnsName", "EcsClusterName", "EcsServiceName",
    "LogGroupName", "DbInstanceIdentifier", "DbEndpointAddress", "DbMasterSecretArn",
    "EfsFileSystemId", "SetupCodeCommand",
]:
    assert out_key in outputs, f"Missing output {out_key}"

print(json.dumps({
    "envNames": sorted(env_entries.keys()),
    "secretNames": sorted(secret_entries.keys()),
    "cfOriginReadTimeout": cf["Origins"][0]["CustomOriginConfig"]["OriginReadTimeout"],
}))
`;

  const parsed = JSON.parse(
    execFileSync("python3", ["-c", verificationScript], {
      env: { ...process.env, REPO_ROOT: repo },
      encoding: "utf8",
    }),
  );

  // Every single env var and secret injected into the Fargate container must match a real variable
  // read by apps/server, packages/db, Node, or postgres.js.
  for (const name of [...parsed.envNames, ...parsed.secretNames]) {
    assert.ok(
      knownRuntimeEnvVars.has(name),
      `Fargate task injects unknown variable ${name} not read by server/db code.`,
    );
  }
  for (const required of [
    "NODE_ENV",
    "HOST",
    "PORT",
    "WORK_SYSTEM_DATA_DIR",
    "DATABASE_URL",
    "WORK_SYSTEM_PUBLIC_URL",
    "WORK_SYSTEM_TRUSTED_PROXIES",
  ]) {
    assert.ok(
      parsed.envNames.includes(required),
      `Missing required Environment variable ${required}`,
    );
  }
  assert.ok(
    websocketHeartbeatMs < parsed.cfOriginReadTimeout * 1000,
    `Server WebSocket heartbeat (${websocketHeartbeatMs}ms) must be shorter than CloudFront OriginReadTimeout (${parsed.cfOriginReadTimeout}s).`,
  );

  const fargateDoc = await readFile(
    join(repo, "ops/aws/README-fargate.md"),
    "utf8",
  );
  assert.match(fargateDoc, /WORK_SYSTEM_SETUP_CODE/);
  assert.match(fargateDoc, /WORK_SYSTEM_TRUSTED_PROXIES/);
  assert.match(fargateDoc, /WORK_SYSTEM_PUBLIC_URL/);
  assert.match(fargateDoc, /com\.amazonaws\.global\.cloudfront\.origin-facing/);
  assert.match(fargateDoc, /OriginGuardSecret/);
  assert.match(fargateDoc, /ghcr\.io/);
  assert.match(fargateDoc, /create-db-snapshot/);
  assert.match(fargateDoc, /DbSnapshotIdentifier/);
  assert.match(fargateDoc, /Deployment Circuit Breaker/i);
  assert.match(fargateDoc, /MinimumHealthyPercent:\s*0/);
  assert.match(fargateDoc, /https:\/\/aws\.amazon\.com\/fargate\/pricing\//);
  assert.match(
    fargateDoc,
    /https:\/\/aws\.amazon\.com\/rds\/postgresql\/pricing\//,
  );
  assert.match(fargateDoc, /https:\/\/aws\.amazon\.com\/efs\/pricing\//);
  assert.match(
    fargateDoc,
    /https:\/\/aws\.amazon\.com\/elasticloadbalancing\/pricing\//,
  );
  assert.match(fargateDoc, /https:\/\/aws\.amazon\.com\/cloudfront\/pricing\//);
  assert.match(
    fargateDoc,
    /https:\/\/aws\.amazon\.com\/secrets-manager\/pricing\//,
  );
  assert.match(fargateDoc, /https:\/\/aws\.amazon\.com\/cloudwatch\/pricing\//);
});

test("openDatabase connects with credential-free DATABASE_URL + PGUSER/PGPASSWORD without starting embedded Postgres", async (t) => {
  const hostDir = await mkdtemp(join(tmpdir(), "ws-fargate-pg-host-"));
  const clientDir = await mkdtemp(join(tmpdir(), "ws-fargate-pg-client-"));
  // Node runs after hooks in registration order. Disconnect the remote
  // client before stopping its host and removing the live data directory.
  let hostDb, remote;
  t.after(async () => {
    try {
      await remote?.close();
    } finally {
      try {
        await hostDb?.close();
      } finally {
        await Promise.all(
          [clientDir, hostDir].map((dir) =>
            rm(dir, { recursive: true, force: true }),
          ),
        );
      }
    }
  });

  // Start an isolated temporary PostgreSQL server via openDatabase to simulate RDS.
  hostDb = await openDatabase(hostDir);

  const password = (
    await readFile(join(hostDir, "postgres.secret"), "utf8")
  ).trim();
  const pidLines = (
    await readFile(join(hostDir, "postgres", "postmaster.pid"), "utf8")
  ).split("\n");
  const port = pidLines[3]?.trim();
  assert.ok(
    port && /^\d+$/.test(port),
    `Expected numeric PG port, got ${port}`,
  );

  const prevUser = process.env.PGUSER;
  const prevPass = process.env.PGPASSWORD;
  process.env.PGUSER = "work_system";
  process.env.PGPASSWORD = password;
  t.after(() => {
    if (prevUser === undefined) delete process.env.PGUSER;
    else process.env.PGUSER = prevUser;
    if (prevPass === undefined) delete process.env.PGPASSWORD;
    else process.env.PGPASSWORD = prevPass;
  });

  // Connect using the exact Fargate pattern: no credentials in DATABASE_URL,
  // username/password supplied via PGUSER/PGPASSWORD (ECS Secrets Manager).
  remote = await openDatabase(
    clientDir,
    `postgres://127.0.0.1:${port}/postgres`,
  );

  const [row] = await remote.db.execute(sql`select 1 as ok`);
  assert.equal(Number(row?.ok), 1);

  // Embedded PostgreSQL must NOT be initialized in clientDir when DATABASE_URL is supplied.
  await assert.rejects(
    () => access(join(clientDir, "postgres")),
    /ENOENT/,
    "Embedded Postgres directory must not be created when DATABASE_URL is set",
  );
});
