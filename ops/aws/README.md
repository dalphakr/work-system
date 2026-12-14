# AWS EC2 + 공식 Docker Compose 배포 안내

EC2 한 대에 공식 Docker Compose로 Work System 서버 전체 기능을 설치하고 운영하는 방법(P-208 ①, P-153)을 정리한다.

- **CloudFormation 템플릿**: [work-system-ec2.yaml](work-system-ec2.yaml)
- **공식 Docker Compose 파일**: [../compose/docker-compose.yml](../compose/docker-compose.yml)
- **단독 컨테이너 실행(Fargate 등, 서버 실행 플러그인 제외)**: [../docker-standalone.md](../docker-standalone.md)

---

## 1. 아키텍처와 설계 선택

### 구성 요소

1. **EC2 단일 인스턴스 (Amazon Linux 2023 x86_64 + Docker Engine 26+ CE)** + **고정 Elastic IP**
   - 인스턴스 교체 시에도 동일한 IP와 데이터 볼륨이 자동 재연결된다.
   - Amazon Linux 2023 기본 `dnf` 저장소의 `docker` 패키지는 25.x 계열이라 볼륨 `Subpath`(API 1.45)를 지원하지 않는다. 그래서 `UserData`에서 공식 Docker CE 저장소(EL9 호환 `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-compose-plugin`)를 추가해 **Docker Engine 26 이상**을 설치한다. 저장소 서명 키는 공식 지문 `060A 61C5 1B55 8A7F 742B 77AA C52F EB6B 621E 9F35`와 같을 때만 가져오고, 저장소 파일은 `gpgkey` 없이 `gpgcheck=1`로 직접 써서 이 키로 서명한 패키지만 설치한다.
   - `MetadataOptions`에서 **IMDSv2 필수(`HttpTokens: required`)** 및 **`HttpPutResponseHopLimit: 1`**을 강제해 컨테이너의 메타데이터 접근을 커널 홉 수준에서도 1차 차단한다.
2. **영구 데이터 분리 (`DataVolume`, EBS `gp3` 암호화)**
   - 루트 볼륨(`/dev/xvda`, OS·컨테이너 이미지)과 분리된 별도 `AWS::EC2::Volume`을 `/mnt/work-system-data`에 마운트한다.
   - `DeletionPolicy: Retain` 및 `UpdateReplacePolicy: Retain`을 적용해 스택 삭제나 리소스 교체 시에도 데이터가 사라지지 않는다.
   - `/mnt/work-system-data` 아래에 `server/`(`auth.secret` 등 키·Codex 자격 증명·플러그인 데이터, 내장 PostgreSQL 18 클러스터 `server/postgres`와 그 비밀번호 파일 `postgres.secret`·`sql-sandbox.secret`·`anchor-cleanup.secret`), `caddy/`(Let's Encrypt 인증서), `config/`를 보관한다.
   - **기본 DB는 서버 이미지의 내장 PostgreSQL이다.** 통합 Mac 앱과 같은 경로여서 DBA 단계 없이 원본 SQL 조회, 구조 변경, 행 편집이 모두 열린다. 별도 `postgres` 컨테이너는 이전 템플릿으로 설치해 `postgres/pgdata`가 남아 있는 서버에서만 `local-db` 프로파일로 계속 기동한다. 이 서버는 7절의 절차로 내장 PostgreSQL로 옮긴다.
   - 외부 RDS 주소를 `ServerSecretsArn` 비밀의 `DATABASE_URL`에 넣으면 내장 PostgreSQL을 쓰지 않는다. 이 경우에도 `server/`의 비밀 키와 `caddy/` 상태는 EBS 데이터 볼륨에 그대로 유지된다.
3. **HTTPS 리버스 프록시**
   - **도메인 없음(기본)**: AWS CloudFront 배포가 앞에 붙어 `https://<distribution-id>.cloudfront.net` 주소를 자동 제공한다. CloudFront는 AWS 관리형 `CachingDisabled` 캐시 정책과 `AllViewerAndCloudFrontHeaders-2022-06` 오리진 요청 정책을 사용해 뷰어의 `Host`, `Origin`, `Cookie`, WebSocket 업그레이드 헤더와 `CloudFront-Viewer-Address`를 그대로 전달한다.
     - **오리진 보안 그룹 제한**: `ServerSecurityGroup`의 포트 `80` 수신은 `0.0.0.0/0` 대신 AWS 관리형 prefix list `com.amazonaws.global.cloudfront.origin-facing`만 허용한다. prefix list ID는 리전마다 다르므로 템플릿에 하드코딩하지 않고, CloudFront 모드에서만 생성되는 Lambda 커스텀 리소스(`CloudFrontPrefixList`)가 배포 시점에 현재 리전의 `ec2:DescribeManagedPrefixLists`로 자동 조회한다. 이 prefix list는 항목 수(`MaxEntries`)가 **55**여서 기본 보안 그룹 인바운드 규칙 한도(60)에서 55개를 사용한다(선택 SSH 1개 포함 최대 56/60; 규칙을 더 추가해야 하면 별도 보안 그룹이나 VPC 규칙 한도 상향을 사용한다).
     - **무작위 Origin Guard 비밀 (`OriginGuardSecret`)**: 스택이 AWS Secrets Manager로 40자 무작위 영숫자 비밀(`OriginGuardSecret`, 자동 교체 없음)을 생성한다. CloudFront는 `{{resolve:secretsmanager:...}}`로 이 값을 `X-Work-System-Origin-Guard` 헤더에 넣어 오리진으로 보내고, EC2 인스턴스는 템플릿 평문·`UserData`에 값을 남기지 않은 채 부팅 시 `ServerRole`(해당 비밀 ARN의 `secretsmanager:GetSecretValue`만 허용)로 값을 읽어 `/opt/work-system/.env`(권한 `600`)에 기록한다. `Caddyfile.cloudfront`는 이 헤더가 일치하는 요청만 서버로 전달하고 그 외 요청은 CloudFront HTTPS 주소로 `308` 리다이렉트한다. 네트워크(prefix list)와 비밀 헤더(Secrets Manager) 이중 방어로 임의 클라이언트나 다른 계정의 CloudFront 배포가 오리진에 직접 붙어 `CloudFront-Viewer-Address` 같은 헤더를 위조하는 경로를 차단한다.
   - **도메인 보유(`DomainName` 입력)**: `OriginGuardSecret`과 `CloudFrontPrefixList` 커스텀 리소스는 생성되지 않는다. `ServerSecurityGroup`의 포트 `80`(ACME HTTP-01·HTTPS 리다이렉트)과 `443`이 `0.0.0.0/0`에 열리며, EC2의 Caddy(`Caddyfile`)가 Let's Encrypt 인증서를 자동 발급·갱신해 `https://<DomainName>`으로 직접 종료한다. `HostedZoneId`를 함께 넣으면 Route 53 `A` 레코드도 자동 생성된다.
4. **신뢰 프록시와 사용자 주소 (`WORK_SYSTEM_TRUSTED_PROXIES`, `WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS`)**
   - Compose 내부 네트워크 대역(`172.30.241.0/24`)을 `WORK_SYSTEM_TRUSTED_PROXIES`에 설정해 Caddy에서 넘어오는 `X-Forwarded-Host`·`X-Forwarded-For`만 신뢰한다.
   - 도메인 없음(CloudFront) 방식에서는 Caddy가 보는 바로 앞 주소가 CloudFront 엣지라서 `X-Forwarded-For`만 쓰면 로그인 시도 제한(주소마다 1분에 10회 실패)이 같은 엣지를 지나는 사용자끼리 묶인다. 그래서 CloudFront 모드에 한해 Compose `.env`에 `WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS=true`를 켜고, 서버는 신뢰 프록시(Caddy, `172.30.241.0/24`)에서 온 요청의 `CloudFront-Viewer-Address` IP를 사용자 주소로 쓴다. 도메인 보유 방식(CloudFront 없음)과 자체 Compose 기본값에서는 이 변수를 `false`로 꺼 두어 임의 클라이언트가 보낸 `CloudFront-Viewer-Address` 헤더를 무시한다.
5. **서버 실행 플러그인 격리 (P-153, 07 PX-03)**
   - 전용 브리지 네트워크 `work-system-plugin-isolated`(`br-ws-plugin`, `172.30.240.0/24`, `enable_icc: false`)를 기본 생성한다.
   - `plugin-firewall`이 호스트 `DOCKER-USER`와 `INPUT` 체인에 규칙을 적용해 플러그인 컨테이너에서 `169.254.0.0/16`(클라우드 메타데이터 `169.254.169.254` 등), `127.0.0.0/8`, 호스트 로컬 주소·브리지 게이트웨이, 내부 Compose 대역(`172.30.241.0/24`)으로의 접근을 차단하고 일반 인터넷 통신만 허용한다(P-150).
   - 서버 컨테이너에는 호스트 `/var/run/docker.sock`을 마운트하지 않는다. 대신 `plugin-proxy`(`ops/compose/plugin-proxy.mjs`)만 소켓을 독점하고, `server` 컨테이너는 경량 OCI 심(`ops/compose/plugin-oci.mjs`)을 통해 정책 검증 프록시로만 `work-system-plugin-*` 컨테이너를 띄운다.
   - `plugin-proxy`는 호스트 바인드(`Binds`, `Mounts`의 `Type: "bind"`)와 호스트 경로 문자열을 일체 받지 않고, **Docker Engine 26 이상(API 1.45+)**의 이름 있는 볼륨 `Subpath`(`Mounts` `Type: "volume"`, `VolumeOptions.Subpath`)만 허용한다. `plugin-runtime-data`(`work-system-plugin-runtime`) 볼륨은 `plugin-runtime` 디렉터리만 범위로 삼으므로 서버 비밀(`auth.secret` 등)과 분리된다.
   - 프록시는 시작할 때 Docker `/version`을 한 번 조회해 결과를 로그에 남기고, 엔진 판이 26 미만이거나 API가 1.45 미만이면 컨테이너 생성 요청을 `503`으로 거절한다(fail closed). 또한 `Subpath`에 `..`, 절대 경로, 볼륨 안팎의 심볼릭 링크가 들어오면 즉시 `403`으로 거절하며, 마운트 시점에는 Docker Engine의 `safepath.Join`(`openat2`의 `RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS`와 `/proc/self/fd` 바인드)이 볼륨 경계를 커널 수준에서 강제해 검사와 마운트 사이 경합(TOCTOU)을 없앤다. 플러그인 컨테이너 사용자는 서버 이미지와 같은 `1000:1000`(`ALLOWED_PLUGIN_USER`)만 허용한다.
   - iptables 규칙은 재부팅하면 사라지고 Docker가 `plugin-proxy`를 `plugin-firewall`보다 먼저 다시 띄울 수 있다. 그래서 `plugin-firewall`가 규칙을 건 뒤 현재 부팅 ID를 `plugin-firewall-state` 볼륨의 `ready` 파일에 쓰고, `plugin-proxy`는 이 값이 현재 부팅 ID와 같을 때만 컨테이너 생성을 전달한다. 다르면 `503`으로 거절한다.

### 도메인 없는 사용자의 HTTPS 제공 방식 비교

| 방식 | WebSocket 동작 | 인증서 자동 갱신 | 추가 비용 | 인스턴스 교체 뒤 주소 유지 | 비고 |
|---|---|---|---|---|---|
| **CloudFront 기본 도메인 (채택 기본값)** | 지원 (`wss://`, 유휴 타임아웃 60초; 끊기면 클라이언트가 `after` 커서로 자동 재연결) | AWS 관리형 `*.cloudfront.net` 자동 | AWS 무료 티어(월 1TB 전송·1,000만 요청) 내 사실상 $0 | **유지** (`https://<id>.cloudfront.net` 불변, EIP 오리진 고정) | 도메인·DNS·외부 서비스 의존 없이 1-클릭 HTTPS |
| IP 기반 와일드카드 DNS (`sslip.io` / `nip.io`) + Let's Encrypt | 지원 (Caddy 직접 종료, 유휴 제한 없음) | 조건부 자동 (공용 도메인 rate limit·외부 DNS 장애 위험) | $0 | EIP 유지 시에만 유지 (EIP 교체 시 주소 변경) | 서드파티 DNS 가용성에 의존 |
| **사용자 도메인 + Caddy Let's Encrypt (매개변수 선택)** | 지원 (직접 종료, 긴 유휴 연결 유지) | Caddy ACME 자동 갱신 (EBS에 인증서 영속 저장) | Route 53 사용 시 $0.50/월 (+ 도메인 비용) | **유지** (`DomainName` → 고정 EIP) | 도메인 보유자에게 권장 (`HostedZoneId` 선택) |
| ALB + Route 53 + ACM | 지원 (유휴 타임아웃 최대 4,000초) | ACM DNS 검증 자동 | 높음 (ALB 월 $16~20+·LCU + Route 53) | **유지** | 도메인 없이는 ACM 발급 불가 |

### 서버 컨테이너의 플러그인 컨테이너 실행 방식 비교

| 방식 | 서버 컨테이너 권한 범위 | 장점 | 단점 / 위험 |
|---|---|---|---|
| 호스트 `/var/run/docker.sock` 직접 마운트 | **호스트 root 동등** (`--privileged`, 호스트 `/` 마운트, 다른 컨테이너 `exec` 가능) | 단순함 | 서버 침해 시 즉시 호스트 탈취 |
| 범용 소켓 프록시 (`docker-socket-proxy` 등, 경로 필터만) | 컨테이너 생성·시작·첨부·삭제 경로 허용 | 소켓 직접 노출 제거 | `POST /containers/create` 본문의 `Privileged`·`Binds`·`NetworkMode` 변조를 막지 못함 |
| **정책 검증 소켓 프록시 (`plugin-proxy.mjs`) + OCI 심 (`plugin-oci.mjs`) (채택)** | **`work-system-plugin-*` 생성·입출력·삭제만 허용** (고정 이미지 다이제스트, `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, `Memory<=256m`, `PidsLimit<=64`, 허용 네트워크, 호스트 바인드 전면 거절 및 `plugin-runtime` 이름 있는 볼륨 `Subpath` 2개만 허용; `exec`·`images`·`networks`·`volumes` 전면 403) | **가장 권한이 좁음**, Docker 26+ 볼륨 `Subpath`로 TOCTOU 제거, 서버 이미지에 Docker CLI 추가 불필요, 외부 프록시 이미지 의존 없음 | 프록시 컨테이너 자체는 소켓 보유(외부 미노출, 내부 네트워크 전용), 호스트에 Docker Engine 26+ 필요 |
| Rootless Docker / Podman | user namespace 내부 권한으로 축소 | 호스트 root 권한 축소 | `slirp4netns` 환경에서 `DOCKER-USER` 방화벽 규칙 적용이 불안정하고 Amazon Linux 2023 기본 설정 복잡도 증가 |

---

### 고정 비용 (온디맨드, 2026년 12월 기준 대략)

| 항목 | 서울(ap-northeast-2) | 버지니아(us-east-1) |
|---|---|---|
| EC2 `t3.medium` (730시간) | 약 $38 | 약 $30 |
| EBS `gp3` 데이터 50GB + 루트 | 약 $5 | 약 $4.5 |
| 공인 IPv4(Elastic IP) | $3.65 | $3.65 |
| CloudFront(도메인 없음) | 월 1TB·1천만 요청까지 무료 | 같음 |
| Secrets Manager(`OriginGuardSecret`, 도메인 없음 모드) | $0.40 | $0.40 |
| 합계 | **월 약 $47** | **월 약 $39** |

도메인 없음(CloudFront) 기본 모드에서는 오리진 보호용 비밀 `OriginGuardSecret` 1개(월 $0.40)가 스택과 함께 생성된다(커스텀 도메인 모드에서는 생성되지 않음). prefix list 조회용 Lambda는 스택 생성·업데이트·삭제 시에만 1회 실행되어 무료 티어 내에서 사실상 $0다. 선택 비밀(`RegistryAuthSecretArn`·`ServerSecretsArn`)을 추가하면 비밀당 월 $0.40, Route 53 호스팅 영역은 월 $0.50이 더해진다. 스냅샷과 데이터 전송량은 사용량에 따라 더해진다.

## 2. 저장소 공개 전 서버 이미지 준비 (Q-60)

CloudFormation 템플릿의 기본 이미지 매개변수는 `ServerImageRepository=ghcr.io/jin-su-choi/work-system-server`, `ServerImageTag=latest`다.

앱 저장소가 공개되기 전에는 `ghcr.io` 이미지를 로그인 없이 받을 수 없으므로 아래 두 방법 중 하나를 사용한다.

### 방법 A. 비공개 `ghcr.io` + AWS Secrets Manager (`RegistryAuthSecretArn`)

1. GitHub Container Registry에 이미지를 빌드·푸시한다.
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
2. `read:packages` 권한이 있는 GitHub PAT로 AWS Secrets Manager 비밀을 만든다.
   ```sh
   aws secretsmanager create-secret \
     --name work-system/ghcr-pull \
     --secret-string '{"username":"<github-username>","password":"<github-pat>"}'
   ```
3. CloudFormation 스택 생성 시 `ServerImageRepository`, `ServerImageTag`, `RegistryAuthSecretArn`을 입력한다. 인스턴스 IAM 역할에는 지정한 그 단일 비밀의 `secretsmanager:GetSecretValue` 권한만 추가된다.

### 방법 B. AWS ECR 프라이빗 레지스트리 또는 인스턴스 내 로컬 빌드

ECR 또는 사내 레지스트리에 올린 이미지를 `ServerImageRepository`·`ServerImageTag`에 지정할 수 있다. 공개 전환 후에는 `RegistryAuthSecretArn`을 비워 두고 기본 `ghcr.io` 주소를 그대로 사용한다.

같은 계정의 ECR 저장소(`<계정 ID>.dkr.ecr.<리전>.amazonaws.com/<저장소>`)는 비밀 없이 인스턴스 역할로 받는다. 인스턴스 IAM 역할에는 AWS 관리형 `AmazonEC2ContainerRegistryPullOnly` 정책이 붙고, 부팅 스크립트는 `ServerImageRepository`의 호스트가 ECR이고 `RegistryAuthSecretArn`이 비어 있으면 `/root/.docker/config.json`에 그 호스트의 `ecr-login` 자격 도우미(Amazon Linux 2023 `amazon-ecr-credential-helper`)를 등록한다. 12시간마다 만료되는 ECR 로그인 토큰을 저장하지 않으므로 6절의 `docker compose pull server`도 같은 방법으로 받는다.

Docker가 없는 컴퓨터에서는 `docker save` 묶음을 `crane`(go-containerregistry, 단일 실행 파일)으로 ECR에 올릴 수 있다.

```sh
aws ecr create-repository --repository-name work-system-server --image-tag-mutability IMMUTABLE
aws ecr get-login-password | crane auth login <계정 ID>.dkr.ecr.<리전>.amazonaws.com -u AWS --password-stdin
gunzip -c work-system-server-linux-amd64.tar.gz > work-system-server.tar
crane push work-system-server.tar <계정 ID>.dkr.ecr.<리전>.amazonaws.com/work-system-server:<버전>
```

---

## 3. AWS CloudFormation으로 설치

템플릿 크기(51,200바이트 직접 업로드 한도 미만)를 유지하므로 S3 버킷 없이 AWS CLI 또는 콘솔에서 바로 생성할 수 있다.

### 도메인 없이 배포 (CloudFront 자동 HTTPS)

```sh
aws cloudformation create-stack \
  --stack-name work-system \
  --template-body file://ops/aws/work-system-ec2.yaml \
  --capabilities CAPABILITY_IAM \
  --parameters \
    ParameterKey=InstanceType,ParameterValue=t3.medium \
    ParameterKey=ServerImageRepository,ParameterValue=ghcr.io/jin-su-choi/work-system-server \
    ParameterKey=ServerImageTag,ParameterValue=0.1.1436 \
    ParameterKey=RegistryAuthSecretArn,ParameterValue=arn:aws:secretsmanager:...
```

### 사용자 도메인으로 배포 (Caddy Let's Encrypt + 선택 Route 53)

```sh
aws cloudformation create-stack \
  --stack-name work-system \
  --template-body file://ops/aws/work-system-ec2.yaml \
  --capabilities CAPABILITY_IAM \
  --parameters \
    ParameterKey=InstanceType,ParameterValue=t3.medium \
    ParameterKey=DomainName,ParameterValue=work.example.com \
    ParameterKey=HostedZoneId,ParameterValue=Z0123456789ABCDEF \
    ParameterKey=AcmeEmail,ParameterValue=ops@example.com \
    ParameterKey=ServerImageTag,ParameterValue=0.1.1436
```

- Route 53을 쓰지 않는 외부 DNS(Cloudflare 등)라면 `HostedZoneId`를 비우고, 스택 완료 후 출력의 `ElasticIp`를 가리키는 `A` 레코드를 DNS에 추가한다.

### 외부 RDS(PostgreSQL 18)와 SMTP 연결

기본 설치는 내장 PostgreSQL을 쓰므로 이 절은 외부 DB를 고를 때만 필요하다. 접속 문자열은 템플릿 매개변수로 받지 않는다. 매개변수 값은 인스턴스 UserData와 스택 기록에 남기 때문이다. AWS Secrets Manager에 JSON 비밀을 만들고 그 ARN을 `ServerSecretsArn`에 넣는다. 사용자 SQL을 쓰려면 DBA가 준비한 `ws_sql_sandbox` 암호를 같은 JSON의 `WORK_SYSTEM_SQL_SANDBOX_PASSWORD`에, 참조 정리 로그인 `ws_anchor_cleanup`의 암호를 `WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD`에 넣는다. 두 값은 `openssl rand -hex 32`처럼 만든 임의의 긴 값이면 된다. `DATABASE_URL`, `SMTP_URL`, `WORK_SYSTEM_SQL_SANDBOX_PASSWORD`, `WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD`는 각각 선택할 수 있다. 인스턴스 IAM 역할에는 이 비밀의 `secretsmanager:GetSecretValue`만 더해지고, 부팅 스크립트가 값을 읽어 Compose `.env`(권한 `600`)에 쓴다. `DATABASE_URL`이 있으면 Compose는 `local-db` 프로파일을 끄고 로컬 `postgres` 컨테이너를 실행하지 않는다. `SMTP_URL`을 쓰면 `SmtpFrom` 매개변수도 넣는다.

```sh
aws secretsmanager create-secret --name work-system/server \
  --secret-string '{"DATABASE_URL":"postgres://work_system:<password>@mydb.xxxx.ap-northeast-2.rds.amazonaws.com:5432/work_system?sslmode=require","SMTP_URL":"smtps://user:pass@smtp.example.com:465"}'
# 스택 매개변수
ParameterKey=ServerSecretsArn,ParameterValue=arn:aws:secretsmanager:...:secret:work-system/server-...
```

- RDS 보안 그룹에서 이 스택의 EC2 보안 그룹 또는 `ElasticIp/32`의 TCP `5432` 인바운드를 허용해야 한다.

#### 외부 DB의 DBA 준비

외부 DB에서는 DBA가 [기본 RDB의 사용자 SQL 역할](../README.md#기본-rdb의-사용자-sql-역할-p-213-d5) 절차를 직접 실행한다. RDS 마스터 사용자는 슈퍼유저가 아니므로 첫 기동 전에 릴리스 가드를 설치해야 서버가 기동한다. 인스턴스에는 `psql`이 없으므로 SSM 세션에서 서버 이미지의 SQL 파일과 `postgres:18` 컨테이너로 실행한다.

```sh
cd /opt/work-system
IMG="$(sed -n 's/^WORK_SYSTEM_IMAGE=//p' .env | tr -d '"')"
sudo docker run --rm --entrypoint sh "$IMG" -c 'cat /app/packages/db/sql/release-guard.sql' > /tmp/release-guard.sql
sudo docker run --rm --entrypoint sh "$IMG" -c 'cat /app/packages/db/sql/user-sql-roles.sql' > /tmp/user-sql-roles.sql
sudo docker run --rm --entrypoint sh "$IMG" -c 'cat /app/packages/db/sql/original-row-tracking.sql' > /tmp/original-row-tracking.sql
sudo docker run --rm --entrypoint sh "$IMG" -c 'cat /app/packages/db/sql/reference-cleanup-role.sql' > /tmp/reference-cleanup-role.sql
read -rs DBA_URL   # postgres://<DBA>:<암호>@<RDS 주소>:5432/work_system?sslmode=require
export DBA_URL

# 1. 첫 기동 전: 릴리스 가드 (PRODUCT_ROLE은 DATABASE_URL의 사용자)
sudo docker run --rm -i -e DBA_URL -v /tmp/release-guard.sql:/sql/release-guard.sql:ro postgres:18 \
  sh -c 'psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -v owner=work_system --single-transaction' <<'SQL'
SET LOCAL work_system.release = 'dba-install';
CREATE SCHEMA IF NOT EXISTS work_system_internal AUTHORIZATION :"owner";
\i /sql/release-guard.sql
SQL

# 2. 서버가 첫 이관을 마친 뒤: 사용자 SQL 역할 (DB 소유자에게 ws_sql_reader·ws_sql_writer 부여 포함)
#    DBA 사용자가 DB 소유자와 다른 비슈퍼유저(RDS 마스터 등)이면 ALTER DEFAULT PRIVILEGES 앞에
#    GRANT ws_sql_writer TO CURRENT_USER WITH INHERIT TRUE, SET FALSE; 한 줄을 더한다.
sudo docker run --rm -e DBA_URL -v /tmp/user-sql-roles.sql:/sql/user-sql-roles.sql:ro postgres:18 \
  sh -c 'psql "$DBA_URL" -X -v ON_ERROR_STOP=1 --single-transaction -c "SET LOCAL work_system.release = '"'"'dba-install'"'"'" -f /sql/user-sql-roles.sql'

# 3. 서버가 첫 이관을 마친 뒤: 비슈퍼유저 DB의 원본 행 추적 감시 (P-279, 기존 행 수정·삭제·Revert)
sudo docker run --rm -e DBA_URL -v /tmp/original-row-tracking.sql:/sql/original-row-tracking.sql:ro postgres:18 \
  sh -c 'psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -f /sql/original-row-tracking.sql'

# 4. 서버가 첫 이관을 마친 뒤: 참조 정리 역할 (참조 스키마가 첫 이관에서 만들어진다)
sudo docker run --rm -e DBA_URL -v /tmp/reference-cleanup-role.sql:/sql/reference-cleanup-role.sql:ro postgres:18 \
  sh -c 'psql "$DBA_URL" -X -v ON_ERROR_STOP=1 --single-transaction -c "SET LOCAL work_system.release = '"'"'dba-install'"'"'" -f /sql/reference-cleanup-role.sql'
```

`ws_sql_sandbox`와 `ws_anchor_cleanup`의 로그인 암호는 서버가 받는 `WORK_SYSTEM_SQL_SANDBOX_PASSWORD`, `WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD`와 같아야 한다. 부팅 스크립트가 `ServerSecretsArn` 비밀의 값을 서버 컨테이너 환경에 넣으므로, 실제로 적용된 값을 컨테이너에서 읽어 역할에 설정한다. 값은 화면과 셸 기록에 남지 않는다.

```sh
cd /opt/work-system
SANDBOX="$(sudo docker compose exec -T server printenv WORK_SYSTEM_SQL_SANDBOX_PASSWORD)"
ANCHOR="$(sudo docker compose exec -T server printenv WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD)"
export SANDBOX ANCHOR
sudo docker run --rm -i -e DBA_URL -e SANDBOX -e ANCHOR postgres:18 \
  sh -c 'psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -v pw="$SANDBOX" -v anchor="$ANCHOR" -f -' <<'SQL'
ALTER ROLE ws_sql_sandbox PASSWORD :'pw';
ALTER ROLE ws_anchor_cleanup PASSWORD :'anchor';
SQL
unset SANDBOX ANCHOR DBA_URL
sudo systemctl restart work-system
```

위 절차를 마치면 `DATABASE_URL` 설치에서도 Structured Data의 SQL 조회와 원본 쓰기(Table 만들기, 행 추가·수정·삭제, 구조 변경, Issue 미리보기, 데이터 PR 병합, `Require review`를 끈 원본 반영, History·Revert)가 모두 동작한다(P-255, P-279). `original-row-tracking.sql`을 적용하지 않은 비슈퍼유저 DB에서는 새 행 추가와 구조 변경만 되고 기존 행의 수정·삭제는 `08 DE-13 5-2` 안내와 함께 비활성화된다. `WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD`를 넣지 않으면 서버는 참조 정리 작업을 대기열에 남긴 채 동작하고, 값을 넣고 재시작하면 남은 작업을 처리한다.

### 출력 확인

```sh
aws cloudformation describe-stacks \
  --stack-name work-system \
  --query 'Stacks[0].Outputs' \
  --output table
```

출력 항목:
- `WorkspaceUrl`: 설치 앱에 입력할 **HTTPS 주소** (`https://<id>.cloudfront.net` 또는 `https://<DomainName>`)
- `HttpsMode`: `CloudFront-DefaultDomain` 또는 `CustomDomain-LetsEncrypt`
- `ElasticIp`, `InstanceId`, `DataVolumeId`
- `SetupCodeCommand`: 첫 소유자 등록용 설정 코드 조회 명령

---

## 4. 첫 소유자 등록 (02 A-02~A-11)

빈 데이터베이스로 처음 기동한 원격 서버는 설정 대기 상태(`owner_required`)이며, 원격 접속에서는 서버 로그에 출력된 8자리 `WORK_SYSTEM_SETUP_CODE`가 필요하다(02 A-03).

1. **설정 코드 조회** (SSH 키 없이 SSM Session Manager 사용):
   ```sh
   aws ssm start-session --target <InstanceId>
   ```
   세션 안에서 실행:
   ```sh
   sudo docker compose -f /opt/work-system/docker-compose.yml logs server | grep WORK_SYSTEM_SETUP_CODE
   ```
   (`WORK_SYSTEM_SETUP_CODE=ABCD1234` 형태로 출력된다. 설정 코드는 프로세스 메모리에만 있으며 서버를 재시작하면 새로 발급된다.)
2. **Work System macOS 설치 앱에서 워크스페이스 추가**:
   - 앱의 `Add a workspace` 화면에 CloudFormation 출력의 `WorkspaceUrl`(`https://...`)을 입력한다(02 A-10).
   - 서버가 `owner_required`와 `setupCodeRequired: true`를 반환하면 소유자 만들기 화면이 열린다.
   - 워크스페이스 이름, 이름, 이메일, 비밀번호, 위에서 확인한 8자리 `Setup code`를 입력해 소유자 계정을 생성한다(02 A-04).
3. **첫 공용 모델 등록**:
   - 소유자 생성 직후 열리는 `Add a workspace model` 화면에서 공용 모델을 1개 이상 등록하면 워크스페이스가 운영 상태(`ready`)가 되고 구성원 초대가 가능해진다(02 A-07).
4. **설치본 내려받기 안내 (선택, 02 A-57 / R-01)**:
   - 브라우저로 `WorkspaceUrl`을 열면 안내 페이지가 표시된다. `DesktopDownloadUrl` 매개변수를 지정하면 `Download for macOS` 버튼이 해당 주소로 연결된다.

---

## 5. 자체 Linux 서버에서 공식 Compose 직접 실행

EC2 CloudFormation 없이 일반 Linux 서버(Ubuntu, Debian, Amazon Linux 2023 등)에서 공식 Compose를 바로 쓸 수 있다. **서버 실행 플러그인을 사용하려면 Docker Engine 26 이상(API 1.45+)과 Docker Compose v2.26 이상이 필요하다.** 엔진 판이 26 미만이면 `plugin-proxy`가 플러그인 컨테이너 생성 요청을 `503`으로 거절한다.

```sh
cd ops/compose
cp .env.example .env
# .env에서 WORK_SYSTEM_IMAGE, WORK_SYSTEM_PUBLIC_URL, WORK_SYSTEM_CADDY_SITE,
# POSTGRES_PASSWORD, WORK_SYSTEM_HOST_DATA_DIR 등을 실제 값으로 수정한다.

sudo mkdir -p /var/lib/work-system/{server/plugin-runtime,postgres,caddy/data,caddy/config}
sudo chown -R 1000:1000 /var/lib/work-system/server

docker compose up -d
```

기본은 서버 이미지의 내장 PostgreSQL이며 `WORK_SYSTEM_HOST_DATA_DIR/postgres`에 데이터가 생긴다. 외부 PostgreSQL을 쓰려면 `.env`의 `DATABASE_URL`을 채우고 3절의 DBA 준비를 거친다. 이전 판의 `local-db` 프로파일(별도 `postgres` 컨테이너)로 운영 중인 서버는 `COMPOSE_PROFILES=local-db`와 `DATABASE_URL=postgres://work_system:<POSTGRES_PASSWORD>@postgres:5432/work_system`을 함께 넣어야 계속 기동한다. 이 Compose 판은 `DATABASE_URL`을 더 이상 `postgres` 컨테이너 주소로 채우지 않는다.

서버 컨테이너는 `stop_grace_period: 90s`로 내장 PostgreSQL이 정상 종료할 시간을 둔다. `docker kill`, 짧은 `-t`, 정전이나 OOM으로 멈춰도 다음 기동이 남은 `postmaster.pid`를 정리하고 PostgreSQL의 복구를 거쳐 이어 뜬다(7절 `postmaster.pid`).

---

## 6. 새 버전 적용

**새 버전을 적용하기 전에 반드시 7절의 백업을 먼저 확보한다.**

### 방법 A. 인스턴스 유지 갱신 (권장, 짧은 중단)

SSM Session Manager로 인스턴스에 접속한 뒤 실행한다.

```sh
# 1. /opt/work-system/.env의 WORK_SYSTEM_IMAGE 태그를 새 버전으로 변경
sudo sed -i 's|^WORK_SYSTEM_IMAGE=.*|WORK_SYSTEM_IMAGE=ghcr.io/jin-su-choi/work-system-server:0.1.1500|' /opt/work-system/.env

# 2. 새 이미지 다운로드 및 서버 교체 (기존 /mnt/work-system-data와 DB 그대로 유지)
cd /opt/work-system
sudo docker compose pull server
sudo docker compose up -d --no-deps server

# 3. 기동 및 버전 확인
curl -fsS http://127.0.0.1/healthz
sudo docker compose exec -T server node -e "fetch('http://127.0.0.1:3000/api/commands/server.getInfo',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.text()).then(console.log)"
```

CloudFormation 스택 매개변수(`ServerImageTag`)까지 함께 맞추려면:
1. `aws cloudformation update-stack --stack-name work-system --use-previous-template --capabilities CAPABILITY_IAM ... ParameterKey=ServerImageTag,ParameterValue=0.1.1500`
2. 인스턴스 안에서 `sudo /opt/aws/bin/cfn-init -v --stack work-system --resource ServerInstance --region <region> && sudo /opt/work-system/bootstrap.sh`를 실행한다.

템플릿 파일 자체를 새 판으로 바꾸는 갱신(`--template-body`)도 같은 두 단계로 하고, 2단계를 스택 갱신이 끝난 직후 바로 실행한다. EC2에는 메타데이터 변경을 자동 반영하는 `cfn-hup`이 없으므로 2단계 전까지 인스턴스는 이전 설정으로 동작한다. 특히 도메인 없음(CloudFront) 모드에서 Origin Guard를 스택 ID에서 `OriginGuardSecret`으로 바꾸는 이 판으로 처음 갱신하면, CloudFront는 곧바로 새 비밀 값을 헤더에 넣지만 인스턴스의 `.env`는 이전 값을 유지해 Caddy가 모든 요청을 `308`로 돌려보낸다. 2단계에서 `cfn-init`이 `OriginGuardSecret` ARN을 `stack-config.env`에 다시 쓰고 `bootstrap.sh`가 비밀 값을 `.env`에 기록하고 `systemctl reload-or-restart work-system`으로 설정이 바뀐 컨테이너(Caddy 등)를 다시 만들면 접속이 돌아온다.

- 서버는 기동 시 안전한 추가 스키마 이관과 기본 제공 플러그인(Markdown, Media, PDF) 갱신을 자동 수행한다. 파괴적 스키마 변경(`DROP`/`TRUNCATE`/`ALTER TYPE`)은 거부된다.

---

## 7. 백업·복구 및 인스턴스 교체

**주의: `/mnt/work-system-data/server`의 `auth.secret` 등 키 파일과 PostgreSQL 데이터베이스(글·스레드·첨부 파일·프로필 사진·플러그인 패키지 본문 포함)는 반드시 같은 시점의 쌍으로 백업·복구해야 한다.** `auth.secret`이 바뀌거나 유실되면 기존 세션과 암호화된 GitHub/AI 모델 비밀을 복호화할 수 없다.

### 백업

#### 내장 PostgreSQL(기본) 사용 시

DB 클러스터(`server/postgres`)와 키 파일이 모두 데이터 볼륨에 있으므로 정지 후 EBS 스냅샷 하나가 시점이 일치하는 백업이다. 스냅샷은 생성 요청 시점의 볼륨을 담으므로 `create-snapshot`이 ID를 돌려준 직후 서비스를 다시 시작해도 된다.

```sh
sudo systemctl stop work-system.service   # 서버가 내장 PostgreSQL을 정상 종료할 때까지 최대 90초
test ! -e /mnt/work-system-data/server/postgres/postmaster.pid && echo "stopped cleanly"
aws ec2 create-snapshot --volume-id <DataVolumeId> --description "work-system-<날짜>"
sudo systemctl start work-system.service
```

#### 이전 local-db 프로파일(별도 postgres 컨테이너) 사용 시

1. 일관된 스냅샷을 위해 서비스를 잠시 정상 종료한다(또는 온라인 `pg_dump` + 서버 데이터 디렉터리 백업을 병행한다).
   ```sh
   # 방법 1: 무중단 논리 백업 (pg_dump + /data 파일 아카이브)
   sudo mkdir -p /mnt/work-system-data/backups
   TS="$(date +%Y%m%d-%H%M%S)"
   cd /opt/work-system
   sudo docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' \
     > "/mnt/work-system-data/backups/db-${TS}.dump"
   sudo tar -czf "/mnt/work-system-data/backups/server-${TS}.tar.gz" -C /mnt/work-system-data server config caddy

   # 방법 2: 정지 후 EBS 스냅샷 (가장 완전한 시점 일치 백업)
   sudo systemctl stop work-system.service
   aws ec2 create-snapshot --volume-id <DataVolumeId> --description "work-system-${TS}"
   sudo systemctl start work-system.service
   ```

#### 외부 RDS 사용 시

1. `aws rds create-db-snapshot`으로 RDS 스냅샷을 생성한다(또는 `pg_dump --format=custom`).
2. 같은 시점에 `aws ec2 create-snapshot --volume-id <DataVolumeId>`로 `/mnt/work-system-data/server`의 비밀 키와 `server-codex/`를 함께 백업한다.

### EC2 인스턴스 교체 (인스턴스 유형·AMI 변경)

`DataVolume`과 `ServerEip`가 `ServerInstance`와 분리된 리소스이므로, CloudFormation에서 `InstanceType`이나 `AmiId`를 바꿔 업데이트하면:

1. 새 EC2 인스턴스가 기동된다.
2. CloudFormation이 기존 `DataVolume`과 `ServerEip`를 새 인스턴스에 자동 재연결한다.
3. `bootstrap.sh`는 기존 파일시스템(`blkid` 존재)을 포맷하지 않고 `/mnt/work-system-data`에 마운트하며, 기존 `/mnt/work-system-data/config/postgres.env`의 비밀번호와 `server/auth.secret`, `postgres/`, `caddy/` 인증서를 그대로 사용한다.
4. `WorkspaceUrl`(CloudFront 또는 커스텀 도메인)은 **변경되지 않으며** 기존 데스크톱 앱 등록이 그대로 동작한다.

### 스냅샷에서 복구 및 이전 버전 롤백

새 버전이 DB 스키마를 추가한 뒤 이전 버전으로 되돌려야 하면, 이전 버전 서버는 스키마 불일치 보호로 새 DB를 열지 않는다. 전환 전에 찍어 둔 백업 쌍으로 복구한다.

- **EBS 스냅샷으로 새 스택에 복구**:
  새 CloudFormation 스택을 만들 때 `DataVolumeSnapshotId` 매개변수에 백업해 둔 EBS 스냅샷 ID(`snap-...`)를 넣고, `ServerImageTag`에 이전 버전 태그를 지정한다. 새 스택은 새 CloudFront 주소를 받으므로 데스크톱 앱은 새 `WorkspaceUrl`로 다시 접속한다. 같은 VPC CIDR을 쓰는 스택이 이미 있으면 `VpcCidr`를 다른 값으로 준다.
  기존 스택을 업데이트하며 `DataVolumeSnapshotId`만 바꾸는 방법은 쓸 수 없다. EC2 볼륨은 `SnapshotId`를 업데이트로 바꾸지 못해 `DataVolume`이 "Volume properties other than AutoEnableIO, type, size, and IOPS cannot be updated."로 실패하고, 되돌리기도 같은 이유로 `UPDATE_ROLLBACK_FAILED`에 멈춘다. 이미 그 상태라면 `aws cloudformation continue-update-rollback --stack-name <스택> --resources-to-skip DataVolume`으로 스택을 되돌린다. 기존 주소를 유지해야 하면 아래 논리 백업으로 복구한다.
- **논리 백업(`pg_dump` + `tar`) 복구** (이전 local-db 프로파일):
  ```sh
  sudo systemctl stop work-system.service
  sudo tar -xzf "/mnt/work-system-data/backups/server-${TS}.tar.gz" -C /mnt/work-system-data
  sudo chown -R 1000:1000 /mnt/work-system-data/server
  cd /opt/work-system
  sudo docker compose up -d postgres
  sudo docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
    < "/mnt/work-system-data/backups/db-${TS}.dump"
  sudo systemctl start work-system.service
  ```

### 이전 local-db 설치를 내장 PostgreSQL로 옮기기

이전 템플릿은 별도 `postgres` 컨테이너(`/mnt/work-system-data/postgres/pgdata`)를 썼다. 이 판의 템플릿은 그 데이터가 남아 있으면 `local-db` 프로파일을 유지하므로 갱신만으로는 DB가 바뀌지 않는다. 아래 순서로 옮기며 주소(`WorkspaceUrl`)와 데이터 볼륨은 그대로다. 서버 이미지는 0.1.1548 이상이어야 한다.

1. 6절의 방법으로 스택을 이 판의 템플릿으로 갱신하고 `cfn-init`과 `bootstrap.sh`를 실행한다. 서비스는 계속 `local-db`로 동작한다.
2. 위의 정지 후 EBS 스냅샷을 만든다.
3. [migrate-local-db-to-embedded.sh](migrate-local-db-to-embedded.sh)를 인스턴스에서 root로 실행한다. 로컬 저장소에서 SSM으로 보내는 예:
   ```sh
   aws ssm send-command --instance-ids <InstanceId> --document-name AWS-RunShellScript \
     --parameters "$(python3 -c 'import json;print(json.dumps({"commands":[open("ops/aws/migrate-local-db-to-embedded.sh").read()],"executionTimeout":["1800"]}))')"
   ```
4. `WorkspaceUrl`에서 로그인, 글·첨부, Database 화면의 SQL 조회를 확인한다.

스크립트가 하는 일은 다음과 같다.

- 서비스를 멈추고 `postgres` 컨테이너에서 `pg_dump -Fc`와 `pg_dumpall --roles-only`를 `/mnt/work-system-data/backups/local-db-<시각>`에 받는다.
- 서버 이미지로 일회성 컨테이너를 띄워 서버와 같은 설정으로 내장 클러스터를 만들고, 역할과 덤프를 데이터베이스 `postgres`(내장 설치의 제품 DB)에 복원한다.
- 복원한 `ws_sql_sandbox`와 `ws_anchor_cleanup`은 이전 암호를 가진다. 서버는 기동할 때마다 두 역할의 암호를 `server/sql-sandbox.secret`, `server/anchor-cleanup.secret`의 값으로 다시 맞추므로 따로 바꾸지 않는다.
- 다른 이름의 데이터베이스로 복원하면 `GRANT CREATE ON DATABASE` 같은 데이터베이스 수준 권한이 따라오지 않는다. 그래서 `user-sql-roles.sql`에서 `CREATE ROLE` 줄을 뺀 나머지를 `work_system.release = 'dba-install'`로 다시 적용한다. 빠지면 Table 만들기가 권한 오류로 실패한다.
- 내장 클러스터를 정상 종료한 뒤 `postgres/`를 `postgres.legacy-<시각>`으로 옮기고 `bootstrap.sh`로 내장 PostgreSQL 구성으로 다시 기동한다.

되돌리려면 서비스를 멈추고 `server/postgres`를 다른 이름으로 옮긴 뒤 `postgres.legacy-<시각>`을 `postgres`로 되돌리고 `bootstrap.sh`를 실행한다. 확인이 끝나면 `postgres.legacy-<시각>`과 `backups/local-db-<시각>`을 지운다.

### 내장 PostgreSQL이 기동을 거절할 때 (`postmaster.pid`)

서버가 내장 PostgreSQL을 정상 종료하지 못하면 `server/postgres/postmaster.pid`가 남는다. 다음 기동은 같은 볼륨을 쥔 다른 서버 컨테이너가 없고 그 PostgreSQL이 더 이상 돌지 않음을 확인한 뒤 파일을 지우고 이어 뜬다. 서버 로그에 `Removing …/postmaster.pid: its PostgreSQL (PID …) is no longer running.`이 한 줄 남는다.

다음 두 경우에는 지금처럼 기동을 거절한다. 손으로 `postmaster.pid`를 지우지 않는다.

- 같은 볼륨으로 다른 서버 컨테이너가 돌고 있다. 로그는 `[Errno 11] Resource temporarily unavailable`이다. 그 컨테이너를 먼저 멈춘다.
- 같은 컨테이너 안에서 그 클러스터의 PostgreSQL이 아직 돈다. 로그는 `Cannot confirm the previous embedded cluster has stopped` 또는 `PostgreSQL (PID …) still runs on …`이다. 컨테이너를 정상 종료(`docker stop`)한 뒤 다시 띄운다.

이 자동 정리가 없는 이전 이미지에서는 서비스를 멈춘 상태에서 같은 이미지로 클러스터를 한 번 기동·정상 종료해 파일을 정리한다.

```sh
cd /opt/work-system
sudo systemctl stop work-system.service
IMG="$(sed -n 's/^WORK_SYSTEM_IMAGE=//p' .env | tr -d '"')"
BIN="$(sudo docker run --rm --entrypoint sh "$IMG" -c 'dirname "$(find /app/node_modules -name pg_ctl -type f | head -1)"')"
sudo docker run --rm --user 1000:1000 -v /mnt/work-system-data/server:/data --entrypoint sh "$IMG" -c \
  "$BIN/pg_ctl -D /data/postgres -l /tmp/pg.log -w -t 120 -o '-h 127.0.0.1 -c unix_socket_directories=' start && $BIN/pg_ctl -D /data/postgres -w -t 120 -m fast stop"
sudo systemctl start work-system.service
```

---

## 8. 차단 없이 서버 플러그인 실행 설정의 위험 (P-153)

기본 구성에서는 `WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=0`(CloudFormation 매개변수 `AllowUnblockedPluginNetwork=false`)가 적용된다. `plugin-firewall`이 호스트 `DOCKER-USER`·`INPUT` 규칙을 적용하지 못하면 처음 기동 때는 `plugin-proxy`가 뜨지 않고, 재부팅 뒤처럼 프록시가 먼저 떠 있는 경우에도 현재 부팅의 방화벽 표시가 없으면 컨테이너 생성을 `503`으로 거절한다. 그래서 차단 없이 플러그인이 몰래 실행되지 않는다.

호스트 커널·방화벽 제약으로 `plugin-firewall`을 쓸 수 없거나 사내망 별도 방화벽이 차단을 대신하는 경우에만 운영자가 명시적으로 `WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=1`을 켜서 차단을 끌 수 있다(07 PX-03, P-153; 서버 기동 로그에도 경고가 남는다).

- **Docker Compose**:
  ```sh
  docker compose -f docker-compose.yml -f docker-compose.unblocked-plugins.yml up -d
  ```
- **CloudFormation**: `AllowUnblockedPluginNetwork=true` 선택 (`.env`에 `WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=1` 설정)

### 차단을 끌 때의 보안 위험

1. **클라우드 메타데이터 노출 (`169.254.0.0/16`)**:
   - 방화벽 차단이 꺼지면 플러그인 컨테이너가 `169.254.169.254`(AWS IMDS), `169.254.170.2`(ECS 자격 증명), `fd00:ec2::254` 등에 네트워크 패킷을 보낼 수 있다.
   - 이 CloudFormation 템플릿은 EC2에서 IMDSv2(`HttpTokens: required`)와 `HttpPutResponseHopLimit: 1`을 추가 방어선으로 강제하지만, 일반 Linux 호스트·타 클라우드·IMDSv1 환경에서는 IAM 역할 자격 증명이 탈취될 수 있다.
2. **호스트 로컬 서비스 접근**:
   - 플러그인 컨테이너가 브리지 게이트웨이(`172.30.240.1`)나 호스트 인터페이스 IP로 호스트에 바인딩된 관리 포트·로컬 데몬·모니터링 엔드포인트에 접근할 수 있다.
3. **내부 Compose 서비스 접근**:
   - 방화벽의 `172.30.241.0/24` 차단 규칙이 사라지므로 같은 호스트의 PostgreSQL·Work System 서버·`plugin-proxy` 대역에 네트워크 경로가 열릴 수 있다.

**위험을 감수하고 차단 해제 옵션을 켜더라도 `plugin-proxy`의 컨테이너 격리 정책(`--read-only`, `--cap-drop=ALL`, `no-new-privileges`, 비루트 UID `1000:1000`, 고정 다이제스트 이미지, 호스트 바인드 전면 거절 및 `plugin-runtime` 볼륨 `Subpath` 제한)은 그대로 유지된다.** 신뢰할 수 없는 서드파티 플러그인은 `Run on: Each member's computer`(07 PX-12)로 실행하거나 기본 차단 설정(`false`)을 유지한다.
