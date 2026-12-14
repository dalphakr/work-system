# AWS ECS Fargate + RDS + ALB + EFS 배포 안내

AWS ECS Fargate, Amazon RDS(PostgreSQL 18), Application Load Balancer(ALB), Amazon EFS를 CloudFormation 템플릿 하나로 배포하고 운영하는 방법(P-212)을 정리한다. 호스트 OS와 Docker 데몬을 직접 관리하지 않아도 되며, **서버에서 실행하는 플러그인(`Run on: Workspace server`)만 제외하고 모든 기능이 동작한다.**

- **CloudFormation 템플릿 (Fargate)**: [work-system-fargate.yaml](work-system-fargate.yaml)
- **EC2 단일 호스트 + 공식 Compose (서버 실행 플러그인 포함 전체 기능)**: [README.md](README.md) · [work-system-ec2.yaml](work-system-ec2.yaml)
- **단독 컨테이너 실행 규약**: [../docker-standalone.md](../docker-standalone.md)

---

## 1. 아키텍처와 설계 선택

### 구성 요소와 네트워크 배치 (NAT 게이트웨이 없는 저비용 기본 배치)

1. **VPC (2개 가용 영역, NAT 게이트웨이 미사용)**
   - **공인 서브넷 2개 (`PublicSubnetA`, `PublicSubnetB`)**: ALB와 ECS Fargate 태스크(`AssignPublicIp: ENABLED`)를 배치한다.
     - NAT 게이트웨이(AZ당 시간당 비용 + 데이터 처리 요금)와 Secrets Manager·ECR·CloudWatch Logs용 VPC 인터페이스 엔드포인트 고정비를 없애기 위한 기본 배치다.
     - Fargate 태스크는 공인 IP로 이미지 레지스트리(`ghcr.io`·ECR), Secrets Manager, CloudWatch Logs, GitHub API, AI 모델 API, SMTP에 직접 아웃바운드 연결한다.
     - **인바운드 차단**: `AlbSecurityGroup`은 도메인 없음(CloudFront) 모드에서 포트 `80` 수신을 AWS 관리형 prefix list `com.amazonaws.global.cloudfront.origin-facing`으로만 제한한다(`0.0.0.0/0` 미허용; prefix list ID는 Lambda 커스텀 리소스 `CloudFrontPrefixList`가 배포 리전에서 자동 조회하며 규칙 한도 55/60을 사용). 도메인 보유 모드에서는 포트 `80`·`443`이 `0.0.0.0/0`에 열린다. `TaskSecurityGroup`은 **`AlbSecurityGroup`에서 오는 TCP `3000`만 허용**한다(`0.0.0.0/0` 인바운드 없음).
   - **격리 사설 서브넷 2개 (`PrivateSubnetA`, `PrivateSubnetB`)**: 인터넷 게이트웨이 경로가 전혀 없는 `PrivateRouteTable`에 연결한다.
     - **Amazon RDS PostgreSQL 18 (`Database`)**: `PubliclyAccessible: false`, `DbSecurityGroup`은 **`TaskSecurityGroup`에서 오는 TCP `5432`만 허용**한다.
     - **Amazon EFS (`DataFileSystem`)**: 마운트 대상 2개를 격리 사설 서브넷에 두고, `EfsSecurityGroup`은 **`TaskSecurityGroup`에서 오는 NFS `2049`만 허용**한다.
2. **영구 데이터 분리 (컨테이너 교체 후 데이터 보존)**
   - **RDS PostgreSQL 18**: 글, 스레드, 첨부 파일, 아바타, 플러그인 패키지 본문을 저장한다. `StorageEncrypted: true`, `DeletionPolicy: Snapshot`, `UpdateReplacePolicy: Snapshot`과 자동 백업(`DbBackupRetentionDays`, 기본 7일)을 적용한다. AWS Free plan 계정은 1일을 넘는 보존 기간을 거절해 스택이 롤백되므로 `DbBackupRetentionDays=1`로 만든다.
   - **EFS + Access Point (`/server-data` → 컨테이너 `/data`)**: `auth.secret`, `plugins.secret`, `plugin-views.secret`, `plugin-download.secret`, `server-codex/`를 보관한다. `Encrypted: true`, `DeletionPolicy: Retain`, `UpdateReplacePolicy: Retain`, `BackupPolicy: ENABLED`를 적용한다.
   - **심볼릭 링크 탈출 차단 및 고정 사용자**: EFS Access Point(`DataAccessPoint`)가 경로를 `/server-data`로 고정하고 POSIX 사용자를 `1000:1000`(`0700`)으로 강제하며, 전송 중 암호화(`TransitEncryption: ENABLED`)와 IAM 권한(`IAM: ENABLED`)을 필수로 요구한다. 컨테이너 역시 `User: "1000:1000"`, `Capabilities.Drop: [ALL]`로 고정해 호스트 경로 마운트나 심볼릭 링크 탈출 경로가 없다.
   - **내장 PostgreSQL 기동 차단**: 태스크 정의가 `DATABASE_URL`(비비밀 호스트/포트/DB 이름 + `?sslmode=require`)을 항상 주입하고, `PGUSER`·`PGPASSWORD`를 스택의 Secrets Manager 비밀(`DatabaseSecret`)에서 필수 주입한다. `DATABASE_URL`이 비어 있을 수 없고 비밀 조회 실패 시 ECS가 태스크 시작 자체를 중단하므로 EFS 위에 내장 PostgreSQL이 실수로 켜지지 않는다.
3. **비밀값 관리와 최소 권한 IAM**
   - 템플릿 매개변수나 평문 `Environment`에는 어떤 비밀번호나 접속 자격 증명도 넣지 않는다.
   - RDS 마스터 비밀번호는 스택이 만드는 Secrets Manager 비밀 `DatabaseSecret`(`GenerateSecretString`, 40자, 교체 일정 없음)이 생성하고, `Database`는 `{{resolve:secretsmanager:...}}`로 같은 값을 받는다. ECS `Secrets`(`valueFrom`)로 `PGUSER`·`PGPASSWORD`만 컨테이너에 주입한다.
   - RDS 관리형 비밀(`ManageMasterUserPassword`)은 쓰지 않는다. 관리형 비밀은 기본으로 7일마다 교체되는데, ECS는 태스크 시작 때만 비밀을 읽으므로 교체 뒤 실행 중인 태스크의 새 DB 연결이 인증에 실패한다. 비밀번호를 바꿔야 하면 6절의 스택 업데이트와 같은 창에서 비밀 값과 `aws rds modify-db-instance --master-user-password`를 함께 바꾸고 서비스를 다시 배포한다.
   - 비공개 레지스트리 자격 증명(`RegistryAuthSecretArn`)은 ECS `RepositoryCredentials`로, 선택 SMTP 접속 정보(`ServerSecretsArn`)는 ECS `Secrets`의 `SMTP_URL`로 주입한다.
   - 도메인 없음(CloudFront) 모드에서는 오리진 보호용 비밀 `OriginGuardSecret`(`GenerateSecretString`, 40자 영숫자, 교체 일정 없음)도 함께 생성된다. CloudFront의 `OriginCustomHeaders`와 `AlbCloudFrontRule`이 `{{resolve:secretsmanager:...}}`로 같은 값을 참조하며, 템플릿 평문이나 컨테이너 환경 변수에는 남지 않는다.
   - `TaskExecutionRole`은 스택의 로그 그룹과 지정한 비밀 ARN(`DatabaseSecret` 및 선택 `RegistryAuthSecretArn`·`ServerSecretsArn`)에만 접근할 수 있으며 `OriginGuardSecret` 접근 권한은 없다. 컨테이너 프로세스가 쓰는 `TaskRole`은 `DataAccessPoint`를 통한 `DataFileSystem` 마운트·쓰기 권한만 가진다(Secrets Manager 접근 권한 없음).
4. **HTTPS와 신뢰 프록시 (`WORK_SYSTEM_PUBLIC_URL`, `WORK_SYSTEM_TRUSTED_PROXIES`)**
   - **도메인 없음(기본, `DomainName` 비움)**: CloudFront 기본 도메인(`https://<id>.cloudfront.net`)을 ALB 앞에 둔다([EC2 안내](README.md)의 도메인 없음 방식과 동일).
     - CloudFront는 AWS 관리형 `CachingDisabled` 캐시 정책과 `AllViewerAndCloudFrontHeaders-2022-06` 오리진 요청 정책을 사용해 뷰어의 `Host`(`<id>.cloudfront.net`), `Origin`, `Cookie`, WebSocket 업그레이드 헤더와 `CloudFront-Viewer-Address`를 ALB를 거쳐 서버에 그대로 전달한다.
     - 이 방식에서는 ALB가 붙이는 `X-Forwarded-For`의 바로 앞 주소가 CloudFront 엣지라서 로그인 시도 제한이 사용자 대신 엣지 주소 단위로 묶인다. 그래서 태스크 정의가 `WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS=true`를 넣고, 서버는 신뢰 프록시(ALB 서브넷)에서 온 요청에 한해 `CloudFront-Viewer-Address`의 IP를 사용자 주소로 쓴다. 도메인 보유 방식(CloudFront 없음)에서는 이 변수를 넣지 않는다.
     - **오리진 이중 보호(prefix list + 무작위 비밀 헤더)**: `AlbSecurityGroup`의 포트 `80` 수신을 AWS 관리형 prefix list `com.amazonaws.global.cloudfront.origin-facing`(Lambda 커스텀 리소스 `CloudFrontPrefixList`로 리전별 자동 조회, 항목 수 `MaxEntries=55` ≤ 기본 보안 그룹 한도 60)으로만 제한해 인터넷 직접 접속을 VPC 수준에서 차단한다. 동시에 CloudFront가 오리진 요청에 스택의 Secrets Manager 무작위 비밀(`OriginGuardSecret`, 40자 영숫자)을 `X-Work-System-Origin-Guard` 헤더로 붙이고, ALB 포트 `80` 리스너(`AlbCloudFrontRule`)는 이 값이 일치하는 요청만 `ServerTargetGroup`으로 전달한다(불일치 요청은 `301`로 CloudFront HTTPS 주소로 리다이렉트). 다른 AWS 계정의 CloudFront 배포가 ALB를 오리진으로 지정해 `CloudFront-Viewer-Address` 같은 헤더를 위조하는 경로도 함께 막힌다.
   - **도메인 보유(`DomainName` 입력)**: `OriginGuardSecret`과 `CloudFrontPrefixList` 커스텀 리소스는 생성되지 않으며, CloudFront 없이 ALB 포트 `443`이 ACM 인증서(TLS 1.3 `ELBSecurityPolicy-TLS13-1-2-2021-06`)로 HTTPS를 직접 종료하고 포트 `80`은 `301`로 HTTPS `443`에 리다이렉트한다. `HostedZoneId`를 넣으면 ACM DNS 검증 레코드와 Route 53 Alias `A` 레코드가 자동 생성된다.
   - **신뢰 프록시**: `WORK_SYSTEM_TRUSTED_PROXIES`에는 ALB가 배치된 두 공인 서브넷 CIDR만 자동 주입된다(기본 `10.42.0.0/24,10.42.1.0/24`). 초대 링크, 비밀번호 재설정 링크, 설치본 내려받기 안내 페이지가 모두 `WORK_SYSTEM_PUBLIC_URL`의 공개 HTTPS 주소로 생성된다.
5. **WebSocket과 긴 연결 유지 설정**
   - **서버 WebSocket 하트비트 (`apps/server/src/realtime.ts`)**: 서버가 `25초`마다 RFC 6455 `ping` 프레임을 보내고 클라이언트(데스크톱 앱·브라우저)의 `pong` 응답을 확인한다.
   - **CloudFront 오리진 타임아웃**: `OriginReadTimeout: 60`, `OriginKeepaliveTimeout: 60`. `25초` ping이 `60초`보다 짧아 도메인 없음(CloudFront) 경로에서도 유휴 WebSocket 연결이 유지된다.
   - **ALB 유휴 타임아웃**: `idle_timeout.timeout_seconds: 3600`(1시간). 커스텀 도메인 경로에서 장시간 유휴 WebSocket과 긴 HTTP 스트리밍(`pullRequest.generateDescription` NDJSON 등)이 유지된다.
   - **대상 그룹 등록 해제 지연 (`deregistration_delay`)**: `30초`(컨테이너 `StopTimeout: 30`과 일치). 진행 중인 명령·첨부 업로드를 안전하게 마무리하면서도 배포 중단 시간을 불필요하게 늘리지 않는다.
   - **상태 확인**: ALB는 `GET /healthz` (`200`)를 `15초` 간격(`Timeout: 5s`, `Healthy: 2`, `Unhealthy: 3`)으로 검사하고, ECS 서비스의 `HealthCheckGracePeriodSeconds`는 첫 기동 DB 이관과 기본 플러그인 배포를 고려해 `90초`로 둔다. 연결이 일시 끊겨도 클라이언트는 마지막 이벤트 커서(`after`)로 자동 재연결한다.
   - 로컬 런타임은 사용자 컴퓨터의 `localhost`에서 동작하며 서버와는 인증된 HTTP 명령 API와 데스크톱 앱의 `/ws` 연결을 사용한다.
6. **배포 교체 방식 (`MinimumHealthyPercent: 0`, `MaximumPercent: 100`)과 예상 중단 시간**
   - 현재 Work System 서버는 첫 소유자 설정 코드(`WORK_SYSTEM_SETUP_CODE`), 로그인 속도 제한, 서버 공용 Codex 로그인 세션(`live`), 파일 댓글 주소 힌트가 프로세스 메모리에 있고, GitHub 30초 동기화·모델 복구 30초 tick·채널 Context 요약 LLM 호출이 두 태스크에서 중복 실행될 수 있으며, 새 판이 스키마를 바꾼 뒤 옛 판은 재기동이 거부된다.
   - 따라서 ECS 서비스는 **단일 태스크 내렸다 올리기(`DesiredCount: 1`, `MinimumHealthyPercent: 0`, `MaximumPercent: 100`)** 와 **Deployment Circuit Breaker(`Enable: true`, `Rollback: true`)** 를 사용한다.
   - **예상 배포 중단 시간**: **약 45초~90초** (기존 태스크 종료 및 ALB 드레이닝 최대 30초 + 새 Fargate 태스크 기동·이미지 풀·EFS 마운트·DB 이관 ~20~40초 + ALB `/healthz` 2회 통과 15~30초).

---

## 2. 구성 요소와 과금 항목

실제 요금은 리전·사용량·AWS 요금 개정에 따라 달라지므로 각 서비스의 공식 AWS 요금표를 기준으로 확인한다. 기본 구성은 **NAT 게이트웨이와 Multi-AZ RDS를 꺼 두어** Fargate + RDS + ALB + EFS 조합에서 고정비를 최소화한다.

| 구성 요소 | 과금 기준 | 공식 AWS 요금표 |
|---|---|---|
| **AWS Fargate** (`TaskCpu`·`TaskMemory`, 기본 0.5 vCPU / 1 GiB) | vCPU-시간, 메모리 GB-시간, 태스크 공인 IPv4 주소-시간 | [AWS Fargate 요금](https://aws.amazon.com/fargate/pricing/) · [VPC 공인 IPv4 요금](https://aws.amazon.com/vpc/pricing/) |
| **Application Load Balancer (ALB)** | ALB 시간당 고정 요금 + LCU(신규·활성 연결, 처리량, 규칙 평가) | [Elastic Load Balancing 요금](https://aws.amazon.com/elasticloadbalancing/pricing/) |
| **Amazon RDS for PostgreSQL** (기본 `db.t4g.micro`, `gp3` 20 GiB, 백업 7일) | DB 인스턴스 시간(Multi-AZ 선택 시 2배) + `gp3` 저장소(GB-월) + 할당 저장소를 초과하는 자동/수동 백업 스냅샷 | [Amazon RDS for PostgreSQL 요금](https://aws.amazon.com/rds/postgresql/pricing/) |
| **Amazon EFS** (기본 Standard + 30일 미접근 IA 전환 + AWS Backup) | 저장된 데이터(GB-월, Standard/IA) + EFS 자동 백업 저장소 | [Amazon EFS 요금](https://aws.amazon.com/efs/pricing/) · [AWS Backup 요금](https://aws.amazon.com/backup/pricing/) |
| **Amazon CloudFront** (도메인 없음 기본 모드) | HTTP/HTTPS 요청 수 + 인터넷 데이터 송신량(상시 무료 티어 구간 포함; prefix list 조회용 Lambda는 배포 시 1회 실행으로 무료 티어 내 사실상 $0) | [Amazon CloudFront 요금](https://aws.amazon.com/cloudfront/pricing/) |
| **AWS Secrets Manager** | 비밀당 월 요금($0.40/월: `DatabaseSecret` 1개 기본 + CloudFront 모드 `OriginGuardSecret` 1개 추가 + 선택 `RegistryAuthSecretArn`·`ServerSecretsArn`) + API 호출 1만 건당 요금 | [AWS Secrets Manager 요금](https://aws.amazon.com/secrets-manager/pricing/) |
| **Amazon CloudWatch Logs** (30일 보관) | 로그 수집(GB) + 저장(GB-월) | [Amazon CloudWatch 요금](https://aws.amazon.com/cloudwatch/pricing/) |
| **데이터 전송** | AWS에서 인터넷으로 나가는 데이터 전송(GB), 교차 AZ 데이터 전송 | [EC2 데이터 전송 요금](https://aws.amazon.com/ec2/pricing/on-demand/#Data_Transfer) |
| **Amazon Route 53** (선택, `HostedZoneId` 사용 시) | 호스팅 영역 월 요금 + DNS 질의(ALB Alias 질의는 무료, ACM 공개 인증서는 무료) | [Amazon Route 53 요금](https://aws.amazon.com/route53/pricing/) |

---

## 3. 저장소 공개 전 서버 이미지 준비 (Q-60)

템플릿의 기본 이미지 매개변수는 EC2 템플릿과 동일한 `ServerImageRepository=ghcr.io/jin-su-choi/work-system-server`다. `ServerImageTag`는 기본값이 없는 필수 매개변수이고 `latest`는 `Rules`(`PinnedServerImage`)가 거절한다. 움직이는 태그를 쓰면 ECS가 태스크를 다시 띄울 때(장애 교체, 규모 조정) 인수하지 않은 새 이미지가 조용히 올라가고, 6절의 이전 판 되돌리기 기준도 사라지기 때문이다. 버전 태그나 커밋 태그를 넣는다.

앱 저장소가 공개되기 전에는 `ghcr.io` 이미지를 로그인 없이 받을 수 없으므로 아래 두 방법 중 하나를 사용한다.

### 방법 A. 비공개 `ghcr.io` + AWS Secrets Manager (`RegistryAuthSecretArn`)

1. `linux/amd64` 서버 이미지를 빌드해 `ghcr.io`에 푸시한다.
   ```sh
   VERSION="0.1.$(git rev-list --first-parent --count HEAD)"
   COMMIT="$(git rev-parse HEAD)"
   docker build \
     --platform linux/amd64 \
     --build-arg "WORK_SYSTEM_RELEASE_VERSION=${VERSION}" \
     --build-arg "WORK_SYSTEM_RELEASE_COMMIT=${COMMIT}" \
     -t "ghcr.io/<owner>/work-system-server:${VERSION}" \
     .
   docker push "ghcr.io/<owner>/work-system-server:${VERSION}"
   ```
2. `read:packages` 권한이 있는 GitHub PAT로 AWS Secrets Manager 비밀을 만든다(ECS `RepositoryCredentials` 형식과 일치).
   ```sh
   aws secretsmanager create-secret \
     --name work-system/ghcr-pull \
     --secret-string '{"username":"<github-username>","password":"<github-pat>"}'
   ```
3. 스택 생성 시 `ServerImageRepository`, `ServerImageTag`, `RegistryAuthSecretArn`을 입력한다. `TaskExecutionRole`에는 지정한 비밀 ARN에 대한 `secretsmanager:GetSecretValue` 권한만 추가된다.

### 방법 B. Amazon ECR 프라이빗 레지스트리

같은 AWS 계정의 ECR 프라이빗 레지스트리에 이미지를 올린 경우 `RegistryAuthSecretArn`을 비워 두고 `ServerImageRepository=<account>.dkr.ecr.<region>.amazonaws.com/work-system-server`, `ServerImageTag=<version>`만 입력한다(`TaskExecutionRole`에 같은 계정 ECR pull 권한이 포함되어 있다). 저장소가 공개 전환된 뒤에는 `RegistryAuthSecretArn`을 비우고 기본 `ghcr.io` 주소를 그대로 쓴다.

---

## 4. AWS CloudFormation으로 설치

템플릿 크기가 51,200바이트 직접 업로드 한도 미만(약 38KB)이므로 S3 버킷 없이 AWS CLI 또는 콘솔에서 바로 생성할 수 있다.

### 도메인 없이 배포 (CloudFront 자동 HTTPS)

```sh
aws cloudformation create-stack \
  --stack-name work-system-fargate \
  --template-body file://ops/aws/work-system-fargate.yaml \
  --capabilities CAPABILITY_IAM \
  --parameters \
    ParameterKey=ServerImageRepository,ParameterValue=ghcr.io/jin-su-choi/work-system-server \
    ParameterKey=ServerImageTag,ParameterValue=0.1.1446 \
    ParameterKey=RegistryAuthSecretArn,ParameterValue=arn:aws:secretsmanager:...
```

### 사용자 도메인으로 배포 (ALB HTTPS + ACM + 선택 Route 53)

```sh
aws cloudformation create-stack \
  --stack-name work-system-fargate \
  --template-body file://ops/aws/work-system-fargate.yaml \
  --capabilities CAPABILITY_IAM \
  --parameters \
    ParameterKey=DomainName,ParameterValue=work.example.com \
    ParameterKey=HostedZoneId,ParameterValue=Z0123456789ABCDEF \
    ParameterKey=ServerImageTag,ParameterValue=0.1.1446
```

- Route 53을 쓰지 않는 외부 DNS(Cloudflare 등)라면 같은 리전에 ACM 인증서를 미리 발급받아 `CertificateArn`에 넣고 `HostedZoneId`는 비운 뒤, 스택 완료 후 출력의 `AlbDnsName`을 가리키는 `CNAME` 레코드를 DNS에 추가한다.

### 데이터베이스 준비와 사용자 SQL 역할

RDS의 마스터 사용자는 superuser가 아니므로 서버는 DDL 보호 장치(release guard)가 없으면 시작하지 않는다. 태스크마다 서버보다 먼저 `database-guard` 컨테이너가 같은 이미지의 `release-guard.sql`을 적용하고 끝난다. 서버 컨테이너는 이 컨테이너가 성공한 뒤에만 시작한다. DBA가 따로 적용할 것은 없다.

Structured Data의 SQL 조회를 쓰려면 임의의 긴 암호를 값으로만 담은 Secrets Manager 비밀을 만들고 그 ARN을 `SqlSandboxPasswordArn`에 넣는다.

```sh
aws secretsmanager create-secret \
  --name work-system/sql-sandbox \
  --secret-string "$(openssl rand -hex 32)"
```

`database-guard`가 `ws_sql_reader`, `ws_sql_writer`, `ws_sql_sandbox` 역할이 없으면 `user-sql-roles.sql`로 만들고(DB 소유자에게 `ws_sql_reader`, `ws_sql_writer`의 `INHERIT TRUE, SET TRUE` 부여 포함) `ws_sql_sandbox`의 암호를 이 값으로 맞춘다. 서버 첫 이관 뒤 다음 태스크 시작에서는 `original-row-tracking.sql`로 전역 행 추적 감시(`ws_original_row_ddl`, P-279)도 자동 설치한다. ECS는 같은 값을 서버 컨테이너의 `WORK_SYSTEM_SQL_SANDBOX_PASSWORD`로 전달한다. 로그 그룹 `ServerLogGroup`의 `database-guard/` 스트림에 `User SQL roles ready.`가 남으면 준비된 것이다. 실패하면 `User SQL roles not ready:`와 사유가 남고 서버는 SQL 설정 필요 상태로 시작한다. 암호를 바꾸려면 비밀 값을 바꾼 뒤 `aws ecs update-service --force-new-deployment`로 새 태스크를 띄우고, 같은 Owner로 Refresh와 `SELECT 1`을 확인한다.

외부 PostgreSQL(RDS)을 쓰는 설치에서도 Structured Data의 SQL 조회와 원본 쓰기(Table 만들기, 행 추가·수정·삭제, 구조 변경, Issue 미리보기, 데이터 PR 병합, `Require review`를 끈 원본 반영, History·Revert)가 모두 동작한다(P-255, DB-03·DB-15). 미리보기용 격리 PostgreSQL overlay는 서버 컨테이너의 `/tmp` 아래에 첫 미리보기 때 만들어지고 정상 종료 시 정리된다. 계획된 역할·가드 변경이나 primary 전환 전후에는 [외부 DB 유지보수 중지·재개 절차](../README.md#기본-rdb의-사용자-sql-역할-p-213-d5)를 따른다.
### 참조 정리 역할 (`AnchorCleanupPasswordArn`)

글, 채널, 프로젝트, 구성원을 지우면 서버가 그 대상을 가리키던 데이터 참조를 별도 로그인 `ws_anchor_cleanup`으로 정리한다. 이 역할을 쓰려면 임의의 긴 암호를 값으로만 담은 Secrets Manager 비밀을 하나 더 만들고 그 ARN을 `AnchorCleanupPasswordArn`에 넣는다.

```sh
aws secretsmanager create-secret \
  --name work-system/anchor-cleanup \
  --secret-string "$(openssl rand -hex 32)"
```

`database-guard`가 같은 이미지의 `reference-cleanup-role.sql`로 역할을 만들고 태스크를 시작할 때마다 암호를 이 값으로 맞춘다. ECS는 같은 값을 서버 컨테이너의 `WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD`로 전달한다. DB 스냅숏에서 복원해 역할이 이전 암호를 가진 경우에도 다음 태스크에서 맞춰진다.

이 역할은 서버의 첫 이관이 만드는 참조 스키마에 권한을 준다. 새 스택의 첫 태스크에서는 아직 그 스키마가 없으므로 `database-guard/` 로그에 `Anchor cleanup role not ready: start a new task after the server's first start.`가 남고, 서버 로그에 `Anchor cleanup failed. Check the maintenance role and database connection.`가 한 번 남는다. 서버가 `/healthz`에 응답하면 한 번만 새 태스크를 띄운다. 그 사이에 생긴 정리 작업은 대기열에 남았다가 새 태스크에서 처리된다.

```sh
aws ecs update-service --cluster <EcsClusterName> --service <EcsServiceName> --force-new-deployment
```

로그에 `Anchor cleanup role ready.`가 남으면 준비된 것이다. 비밀을 넣지 않으면 서버는 정리 작업을 대기열에 남긴 채 동작한다.

### 선택 SMTP 메일 연결 (`ServerSecretsArn`, `SmtpFrom`)

초대 및 비밀번호 재설정 메일을 쓰려면 AWS Secrets Manager에 JSON 비밀을 만들고 그 ARN을 `ServerSecretsArn`에, 발신 주소를 `SmtpFrom`에 넣는다.

```sh
aws secretsmanager create-secret \
  --name work-system/smtp \
  --secret-string '{"SMTP_URL":"smtps://user:pass@email-smtp.ap-northeast-2.amazonaws.com:465"}'
```

### 출력 확인

```sh
aws cloudformation describe-stacks \
  --stack-name work-system-fargate \
  --query 'Stacks[0].Outputs' \
  --output table
```

주요 출력:
- `WorkspaceUrl`: 데스크톱 앱에 등록할 **HTTPS 주소** (`https://<id>.cloudfront.net` 또는 `https://<DomainName>`)
- `HttpsMode`: `CloudFront-DefaultDomain` 또는 `CustomDomain-AlbAcm`
- `SetupCodeCommand`: CloudWatch Logs에서 8자리 `WORK_SYSTEM_SETUP_CODE`를 조회하는 명령
- `EcsClusterName`, `EcsServiceName`, `LogGroupName`, `DbInstanceIdentifier`, `DbMasterSecretArn`, `EfsFileSystemId`

---

## 5. 첫 소유자 등록 (02 A-02~A-11)

빈 데이터베이스로 처음 기동한 원격 서버는 설정 대기 상태(`owner_required`)이며, 원격 접속에서는 8자리 `WORK_SYSTEM_SETUP_CODE`가 필요하다(02 A-03).

1. **설정 코드 조회** (CloudFormation 출력의 `SetupCodeCommand` 실행):
   ```sh
   aws logs filter-log-events \
     --log-group-name <LogGroupName> \
     --filter-pattern WORK_SYSTEM_SETUP_CODE \
     --query 'events[-1].message' \
     --output text
   ```
   (`WORK_SYSTEM_SETUP_CODE=ABCD1234` 형태로 출력된다. 설정 코드는 프로세스 메모리에만 있으며 태스크가 재시작되면 새로 발급된다.)
2. **Work System macOS 설치 앱에서 워크스페이스 추가**:
   - 앱의 `Add a workspace` 화면에 `WorkspaceUrl`(`https://...`)을 입력한다(02 A-10).
   - 서버가 `owner_required`와 `setupCodeRequired: true`를 반환하면 소유자 만들기 화면이 열린다.
   - 워크스페이스 이름, 이름, 이메일, 비밀번호, 8자리 `Setup code`를 입력해 소유자 계정을 만든다(02 A-04).
3. **첫 공용 모델 등록**:
   - 소유자 생성 직후 `Add a workspace model` 화면에서 공용 모델을 1개 이상 등록하면 워크스페이스가 운영 상태(`ready`)가 되고 구성원 초대가 가능해진다(02 A-07).
4. **설치본 내려받기 안내 (선택, 02 A-57 / R-01)**:
   - 브라우저로 `WorkspaceUrl`을 열면 앱 안내 페이지가 표시된다. `DesktopDownloadUrl`을 지정하면 `Download for macOS` 버튼이 해당 주소로 연결된다.

---

## 6. 새 버전 적용과 실패 시 롤백

> **중요**: 새 버전의 서버가 기동 시 DB에 새 테이블이나 열을 추가하면(`packages/db/src/connection.ts`), 이전 버전 이미지는 파괴적 스키마 변경 보호(`Destructive schema changes require an explicit migration.`) 때문에 새 DB로 기동하지 못한다([ops/README.md](../README.md) 되돌리기 절). **이미지 태그를 올리기 전에 반드시 RDS 수동 스냅숏을 먼저 생성한다.**

### 1단계. 적용 직전 RDS 스냅숏 생성 (필수)

```sh
TS="$(date +%Y%m%d-%H%M%S)"
SNAP_ID="work-system-pre-upgrade-${TS}"

aws rds create-db-snapshot \
  --db-instance-identifier <DbInstanceIdentifier> \
  --db-snapshot-identifier "${SNAP_ID}"

aws rds wait db-snapshot-available \
  --db-snapshot-identifier "${SNAP_ID}"
```

*(EFS는 `BackupPolicy: ENABLED`로 AWS Backup 일일 백업이 켜져 있으며, `auth.secret` 등 키 파일은 교체 시 바뀌지 않는다. 공용 ChatGPT 구독 자격 증명 변경 직후라면 AWS Backup 온디맨드 백업도 함께 찍어 둔다.)*

### 2단계. 새 이미지 태그 적용 (`update-stack`)

```sh
aws cloudformation update-stack \
  --stack-name work-system-fargate \
  --use-previous-template \
  --capabilities CAPABILITY_IAM \
  --parameters \
    ParameterKey=ServerImageTag,ParameterValue=0.1.1500 \
    ParameterKey=ServerImageRepository,UsePreviousValue=true \
    ParameterKey=RegistryAuthSecretArn,UsePreviousValue=true \
    ParameterKey=TaskCpu,UsePreviousValue=true \
    ParameterKey=TaskMemory,UsePreviousValue=true \
    ParameterKey=VpcCidr,UsePreviousValue=true \
    ParameterKey=DomainName,UsePreviousValue=true \
    ParameterKey=HostedZoneId,UsePreviousValue=true \
    ParameterKey=CertificateArn,UsePreviousValue=true \
    ParameterKey=DesktopDownloadUrl,UsePreviousValue=true \
    ParameterKey=DbInstanceClass,UsePreviousValue=true \
    ParameterKey=DbEngineVersion,UsePreviousValue=true \
    ParameterKey=DatabaseName,UsePreviousValue=true \
    ParameterKey=DbAllocatedStorageGb,UsePreviousValue=true \
    ParameterKey=DbBackupRetentionDays,UsePreviousValue=true \
    ParameterKey=DbMultiAz,UsePreviousValue=true \
    ParameterKey=DbSnapshotIdentifier,UsePreviousValue=true \
    ParameterKey=ExistingDataFileSystemId,UsePreviousValue=true \
    ParameterKey=SqlSandboxPasswordArn,UsePreviousValue=true \
    ParameterKey=AnchorCleanupPasswordArn,UsePreviousValue=true \
    ParameterKey=ServerSecretsArn,UsePreviousValue=true \
    ParameterKey=SmtpFrom,UsePreviousValue=true
```

배포 진행 확인:

```sh
aws ecs wait services-stable \
  --cluster <EcsClusterName> \
  --services <EcsServiceName>

curl -fsS "<WorkspaceUrl>/healthz"
curl -fsS -X POST -H 'content-type: application/json' -H "Origin: <WorkspaceUrl>" -d '{}' \
  "<WorkspaceUrl>/api/commands/server.getInfo"
```

### 3단계. 실패 시 자동 롤백 및 DB 스냅숏 복원

- **스키마 변경 전 실패 (이미지 pull 실패, 기동 오류, `/healthz` 실패)**:
  - ECS **Deployment Circuit Breaker**가 실패를 감지해 자동으로 이전 Task Definition으로 롤백하고, CloudFormation 스택 업데이트도 `UPDATE_ROLLBACK_COMPLETE`로 복구한다.
- **스키마 이관이 적용된 뒤 이전 버전으로 되돌려야 하는 경우**:
  - 이전 이미지는 새 스키마의 DB를 열 수 없으므로, 1단계에서 찍어 둔 RDS 스냅숏(`DbSnapshotIdentifier`)과 이전 이미지 태그(`ServerImageTag`)를 함께 지정해 스택을 업데이트한다. (CloudFormation이 기존 DB의 최종 스냅숏을 남긴 뒤 지정 스냅숏에서 새 DB 인스턴스를 복원하고 `DATABASE_URL`과 `PGUSER`/`PGPASSWORD`를 자동 연결한다.)
  - 스냅숏에서 복원하면 템플릿은 `MasterUserPassword`를 넣지 않고 스냅숏의 마스터 비밀번호를 그대로 쓴다. 같은 스택에서 찍은 스냅숏의 비밀번호는 교체되지 않는 `DatabaseSecret` 값과 같으므로 추가 작업이 없다. 다른 스택의 스냅숏으로 복원했다면 기동 전에 `aws rds modify-db-instance --db-instance-identifier <DbInstanceIdentifier> --master-user-password <DatabaseSecret의 password 값> --apply-immediately`로 비밀 값에 맞춘다.
  - `StorageEncrypted: true`는 복원 때도 유지한다. 이 스택이 만든 DB의 스냅숏은 암호화돼 있으므로 그대로 복원된다.
  ```sh
  aws cloudformation update-stack \
    --stack-name work-system-fargate \
    --use-previous-template \
    --capabilities CAPABILITY_IAM \
    --parameters \
      ParameterKey=ServerImageTag,ParameterValue=<이전-버전-태그> \
      ParameterKey=DbSnapshotIdentifier,ParameterValue="${SNAP_ID}" \
      ParameterKey=ServerImageRepository,UsePreviousValue=true \
      ParameterKey=RegistryAuthSecretArn,UsePreviousValue=true \
      ParameterKey=TaskCpu,UsePreviousValue=true \
      ParameterKey=TaskMemory,UsePreviousValue=true \
      ParameterKey=VpcCidr,UsePreviousValue=true \
      ParameterKey=DomainName,UsePreviousValue=true \
      ParameterKey=HostedZoneId,UsePreviousValue=true \
      ParameterKey=CertificateArn,UsePreviousValue=true \
      ParameterKey=DesktopDownloadUrl,UsePreviousValue=true \
      ParameterKey=DbInstanceClass,UsePreviousValue=true \
      ParameterKey=DbEngineVersion,UsePreviousValue=true \
      ParameterKey=DatabaseName,UsePreviousValue=true \
      ParameterKey=DbAllocatedStorageGb,UsePreviousValue=true \
      ParameterKey=DbBackupRetentionDays,UsePreviousValue=true \
      ParameterKey=DbMultiAz,UsePreviousValue=true \
      ParameterKey=ExistingDataFileSystemId,UsePreviousValue=true \
      ParameterKey=SqlSandboxPasswordArn,UsePreviousValue=true \
      ParameterKey=AnchorCleanupPasswordArn,UsePreviousValue=true \
      ParameterKey=ServerSecretsArn,UsePreviousValue=true \
      ParameterKey=SmtpFrom,UsePreviousValue=true
  ```

---

## 7. 백업과 재해 복구

**주의: RDS 데이터베이스(글·스레드·첨부 파일·아바타·플러그인 패키지)와 EFS `/server-data`(`auth.secret`, `plugins.secret`, `plugin-views.secret`, `plugin-download.secret`, `server-codex/`)는 같은 워크스페이스의 쌍이다.** `auth.secret`이 유실되면 기존 세션 쿠키, 초대 토큰, 암호화된 GitHub/AI 모델 비밀을 복호화할 수 없다.

- **자동 백업**:
  - RDS는 `DbBackupRetentionDays`(기본 7일, Free plan 계정은 1일) 동안 일일 자동 백업과 시점 복구(PITR)를 보관한다.
  - EFS는 `BackupPolicy: ENABLED`로 AWS Backup의 자동 일일 백업(기본 35일 보관)을 사용한다.
- **스택 삭제 보호**:
  - `Database`는 `DeletionPolicy: Snapshot`·`UpdateReplacePolicy: Snapshot`으로 삭제·교체 직전 최종 스냅숏을 남긴다.
  - `DataFileSystem`은 `DeletionPolicy: Retain`·`UpdateReplacePolicy: Retain`으로 스택을 지워도 EFS 파일시스템이 삭제되지 않는다.
- **수동 시점 일치 백업**:
  1. `aws rds create-db-snapshot --db-instance-identifier <DbInstanceIdentifier> --db-snapshot-identifier <id>`로 RDS 스냅숏을 생성한다.
  2. AWS Backup 콘솔 또는 `aws backup start-backup-job`으로 `EfsFileSystemId`의 온디맨드 복구 지점을 함께 생성한다.
- **업데이트 명령의 매개변수**: `--use-previous-template`로 업데이트할 때 명령에 적지 않은 매개변수는 기본값으로 돌아간다. 6절의 명령처럼 `ExistingDataFileSystemId`, `SqlSandboxPasswordArn`, `AnchorCleanupPasswordArn`도 `UsePreviousValue=true`로 적는다. `ExistingDataFileSystemId`가 빈 값으로 돌아가면 새 EFS가 만들어져 서버가 `auth.secret` 없는 빈 데이터 폴더로 시작한다. 이 매개변수가 없던 이전 템플릿으로 만든 스택은 템플릿을 한 번 갱신한 뒤부터 이 명령을 쓴다.
- **새 스택에서 복구 (`DbSnapshotIdentifier` + `ExistingDataFileSystemId`)**: 스택을 지웠거나 다른 이름의 스택으로 옮길 때 쓴다.
  1. 지운 스택의 최종 RDS 스냅숏 ID와 남아 있는 EFS ID(이전 스택 출력의 `EfsFileSystemId`)를 확인한다. EFS는 `Retain`이라 스택을 지워도 남는다.
  2. EFS는 한 VPC에만 마운트 대상을 둘 수 있다. 이전 스택이 아직 있으면 먼저 지운다. 이전 스택의 마운트 대상은 스택과 함께 지워진다.
  3. 4절의 생성 명령에 `ParameterKey=DbSnapshotIdentifier,ParameterValue=<스냅숏 ID>`와 `ParameterKey=ExistingDataFileSystemId,ParameterValue=<fs-...>`, 이전과 같은 `SqlSandboxPasswordArn`·`AnchorCleanupPasswordArn`을 더한다.
  4. 새 스택은 같은 EFS의 `/server-data`를 마운트하므로 `auth.secret`과 데이터 폴더가 이어진다. 기존 세션, 초대 링크, 저장된 GitHub/AI 모델 비밀이 그대로 동작하는지 로그인으로 확인한다. 다른 스택의 스냅숏이면 6절 3단계의 안내대로 기동 전에 마스터 비밀번호를 새 스택의 `DatabaseSecret`에 맞춘다.
  5. 이 EFS는 새 스택이 만든 것이 아니므로 새 스택을 지워도 그대로 남는다. 더 쓰지 않으면 직접 지운다.

---

## 8. 서버 실행 플러그인을 쓸 수 없는 이유 (P-208, P-212, 07 PX-03·PX-12)

이 Fargate 배포에서는 **`Run on: Workspace server`로 지정한 플러그인을 실행할 수 없다.**

### 이유

- 서버에서 실행하는 플러그인은 구성원이 추가한 서드파티 MCP 서버 코드를 서버 쪽에서 직접 실행한다. Work System은 07 PX-03과 P-153에 따라 리눅스에서 호스트의 OCI 런타임(`WORK_SYSTEM_PLUGIN_OCI`), 다이제스트 고정 이미지(`WORK_SYSTEM_PLUGIN_IMAGE`), 호스트·루프백·링크로컬(`169.254.169.254` 메타데이터 등)을 막은 전용 격리 네트워크(`WORK_SYSTEM_PLUGIN_OCI_NETWORK`) 안에서만 서버 플러그인을 띄운다.
- AWS Fargate는 컨테이너 안에 호스트 Docker/Podman 소켓이나 중첩 OCI 런타임, 커널 방화벽 제어 권한을 제공하지 않는다.

### 동작

- 템플릿은 `WORK_SYSTEM_PLUGIN_OCI`, `WORK_SYSTEM_PLUGIN_IMAGE`, `WORK_SYSTEM_PLUGIN_OCI_NETWORK`, `WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK`를 의도적으로 설정하지 않는다.
- 서버 기동 시 `initializeServerPluginRuntime()`이 OCI 런타임 부재를 감지해 로그에 비활성화 이유를 남기고, `server.getInfo`와 `plugin.list`에 `serverPlugins: { available: false, reason: "..." }`를 반환한다.
- 서버 실행(`runOn: "server"`) 플러그인 설치·호출·재시작·업데이트 스테이징은 `503 plugin_unavailable`로 거절된다.
- **정상 동작하는 기능**:
  - 기본 제공 플러그인(Markdown, Media, PDF)
  - 각 구성원의 컴퓨터에서 실행하는 플러그인(`Run on: Each member's computer`, `runOn: "device"`)
  - 화면만 있는 패키지(`runOn: null`) 및 원격 MCP 서버(`source: "remote"`)
  - 대화, Issue, PR, GitHub 연동, 첨부 파일, 검색, 공용 모델 등 그 밖의 모든 기능

서버에서 실행하는 플러그인이 필요하면 호스트 Docker 격리 네트워크를 제공하는 [EC2 + 공식 Docker Compose 템플릿](README.md)을 사용한다.
