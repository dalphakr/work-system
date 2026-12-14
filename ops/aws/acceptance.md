# EC2 Compose와 Fargate 공동 설치 시험

12월 4일 전달물은 같은 서버 이미지를 시험할 수 있는 두 템플릿이다. 처음 실행할 때 시험 계정·리전, 예상 가동 시간, 생성·복구·삭제 비용과 남길 백업을 사용자와 함께 확인한다.

| 배치 | 템플릿과 실행 절차 | 필수 입력 | 데이터와 교체 |
| --- | --- | --- | --- |
| EC2 + Compose | [템플릿](work-system-ec2.yaml), [실행·SSM·복구](README.md) | 서버 이미지 저장소와 고정 태그, 비공개 레지스트리이면 읽기 전용 자격의 Secrets Manager ARN | 기본 t3.medium, 루트 gp3 20 GiB, 데이터 gp3 30 GiB. 같은 AZ의 교체 인스턴스에 데이터 볼륨을 다시 연결한다. |
| Fargate | [템플릿](work-system-fargate.yaml), [실행·로그·복구](README-fargate.md) | 같은 이미지와 고정 태그, 비공개 GHCR이면 pull 자격 ARN, 2개 AZ 및 PostgreSQL 18 사용 가능 리전 | 기본 Linux x86_64 태스크 1개(0.5 vCPU/1 GiB), Single-AZ db.t4g.micro·gp3 20 GiB와 EFS. 한 태스크를 내린 뒤 새 태스크에서 같은 글과 첨부를 연다. |

1. [단독 서버 이미지](../docker-standalone.md)의 Dockerfile에서 두 배치에 공통인 linux/amd64 이미지를 준비한다. 게시자가 제공한 저장소·고정 태그와 레지스트리 digest, 이미지의 서버 release.json과 카탈로그 commit을 기록한다. 문서 예시 버전과 latest는 인수 입력으로 쓰지 않는다.
2. 각 템플릿의 생성 예에서 QA 스택 이름과 위 입력을 지정한다. 도메인을 비우면 CloudFront HTTPS를 사용한다. 사용자 도메인 시험 시 EC2는 Caddy·DNS, Fargate는 ALB와 같은 리전 ACM·DNS를 준비한다. 필요할 때만 HostedZoneId를 제공한다. AWS 실행 역할과 CAPABILITY_IAM을 사전에 확인한다.
3. WorkspaceUrl의 healthz와 안내 페이지, 설치 앱의 Owner 생성(EC2는 SSM, Fargate는 해당 로그 그룹에서 최초 코드 확인), 첫 모델, 두 번째 계정의 초대·로그인을 확인한다. 글 ID·첨부 해시·링크의 공개 호스트를 기록한다. Fargate에서는 ALB를 지나는 WebSocket과 런타임 재연결, 서버 실행 플러그인의 사용 불가 응답, 기기 실행·기본 플러그인도 확인한다.
4. 입력을 멈춘 뒤 EC2는 DB·첨부가 함께 있는 볼륨을 일관되게 백업하고, Fargate는 같은 시점의 RDS 스냅숏과 EFS 데이터를 백업한다. 교체 후 같은 글·첨부를 비교하고 실패 후보에서 이전 이미지와 백업을 복구해 다시 비교한다.
5. 삭제 전에 실제 자원 ID·태그와 시험자가 유지하기로 한 백업을 기록한다. 각 스택의 삭제 완료 후 EIP·인스턴스·ECS 태스크·ALB·CloudFront·DB와 마운트 타깃을 확인한다. EC2 데이터 EBS와 Fargate EFS는 Retain, RDS 삭제 시 최종 스냅숏이다. 복구 시험의 임시 볼륨·DB, 수동 스냅숏·백업 및 Lambda 로그 그룹까지 확인해 시험자가 승인한 항목을 정리하고 잔여 저장 요금을 기록한다. 기존 이미지 저장소·공용 자격은 별도로 관리한다.

두 템플릿의 마지막 변경은 #1457(`99f53fb1`)이다. 12월 2일 기준 `275b8eab`의 두 템플릿·Compose·Dockerfile·검사 워크플로는 기존 [Linux 기동 및 양쪽 템플릿 검사](https://github.com/jin-su-choi/work-system-app/actions/runs/46801858139)의 `976745f77eda`와 같다. [오리진 보호 검사](https://github.com/jin-su-choi/work-system-app/actions/runs/46768392117)도 통과했다. AWS에서 스택을 생성한 뒤의 HTTPS·설치 앱 가입·실제 교체·복구·삭제와 최종 비용은 12월 4일부터 공동 시험할 항목이다.
