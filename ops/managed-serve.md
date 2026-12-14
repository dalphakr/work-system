# 새 macOS 단일 서버의 기본 RDB 읽기

이 절차는 비어 있는 별도 설치에 적용한다. 서비스 관리자와 서버 소프트웨어는 신뢰 주체다. 일반 로그인 사용자는 서버를 조작할 OS 자격을 갖지 않는다. 외부 PostgreSQL, 같은 DB를 공유하는 여러 서버, 기존 GUI 계정의 설치는 이 경로에서 읽기를 개방할 수 없다. 기존 앱의 첫 실행과 `service.py install`은 종전 절차를 따른다.

## 최초 준비

1. 관리자가 전용 비로그인 로컬 계정 `_worksystem`을 만든다. 고유한 비루트 UID, 서비스 소유의 홈(0700), `/usr/bin/false` 또는 `/sbin/nologin` 셸, `AuthenticationAuthority = ;DisabledUser;`가 필요하다. admin·wheel 그룹이나 다른 사람과 공유하는 계정은 사용할 수 없다. 비밀번호·원격 로그인·다른 프로그램의 작업 계정을 이 계정에 배정하지 않는다. 이 UID로 임의 코드를 실행할 수 있는 주체는 DB 관리자와 같은 신뢰 경계에 있다.
2. 관리자는 검수한 릴리스의 독립된 체크아웃과 Node·pnpm을 준비한다. 실행 파일·의존 패키지 및 그 상위 디렉터리는 root나 전용 계정이 관리한다. 심볼릭 링크를 지정하면 마지막 링크를 포함한 각 링크의 소유자와 대상 경로를 확인하고, 검증한 실행 파일의 정규 경로를 저장한다. 배포 원격을 읽는 Git 자격은 전용 홈의 자격 증명 도우미나 SSH 설정에 별도로 준비한다. 등록할 주소에는 비밀번호, 토큰, 쿼리, 프래그먼트를 넣지 않는다. HTTPS 주소에는 사용자 이름도 넣지 않는다. 다른 계정의 기존 DB, 자격 또는 백업을 가져와 등록하는 경로는 없다.
3. 아래 명령을 관리자 승인을 받아 실행한다. 빈 고정 경로에 root 소유의 런처와 등록 기록을 만들며, 이미 경로가 있으면 중단한다.

```sh
sudo /usr/bin/python3 -I ops/managed-serve.py enroll \
  --node "<신뢰한 node 절대 경로>" --pnpm "<신뢰한 pnpm 절대 경로>" \
  --remote "<검수한 저장소 주소>" --port "<빈 포트>"
managed="/Library/Application Support/Work System Managed/managed-serve.py"
sudo /usr/bin/python3 -I "$managed" serve
```

별도 터미널에서 `sudo /usr/bin/python3 -I "$managed" deploy <인수한 전체 SHA>`를 실행한다. 기존의 빌드·probe·승격과 active/previous 쌍을 쓰며, 두 ops 진입 파일이 해당 릴리스와 맞아야 한다. 첫 `deploy`가 빈 DB의 `/healthz`와 안내 페이지를 통과하면 설치 앱에서 그 서버 주소를 등록하고 최초 Owner와 워크스페이스를 만든다. 앱이 요구하는 워크스페이스 모델 설정과 Owner 로그인을 마친다. 이 첫 서버 세대는 기동 때 워크스페이스가 0개였으므로 설정 직후에도 임의 읽기를 열 수 없다. 그 `serve`에 SIGTERM(포그라운드에서는 Ctrl-C)을 보내고 부모·Node·해당 postmaster가 종료된 것과 미완료 기록이 없음을 확인한다. 같은 root 소유 런처로 `serve`를 다시 실행한다. 단일 workspace와 역할·가드를 새로 확인한 세대에서 Owner로 `data.query`에 `SELECT lower('A')`와 `SELECT lower('A'::text)`를 보내 각각 `text` 값 `a`를 확인한다. command를 상주시키는 시스템 서비스 등록은 이 초기화 단계에 포함되지 않는다.

## 권한과 종료

root 런처는 현재 PID·전용 UID를 담은 일회성 증명 파일을 읽기 전용으로 연 뒤 경로를 삭제한다. 보조 그룹을 비우고 GID·UID를 영구 강등한 다음에야 서비스 설정을 읽고 제품을 실행한다. root 런처와 enrollment는 전용 UID도 쓸 수 없다. 관리자가 승인한 Node 자식은 상속받은 증명 FD를 검증한다. 부모는 `active.json` 확정 뒤 그 자식·릴리스·물리 DB·postmaster 기동 시각·workspace에 한정한 활성 메시지를 전용 socketpair로 한 번 보낸다. probe에는 FD가 없다. 부모 연결이 끊어지면 그 세대의 읽기는 영구 폐쇄된다. 제어 채널을 지원하지 않는 판에서는 SQL이 계속 닫혀 있다.

## 백업과 복구

- `sudo /usr/bin/python3 -I "$managed" backup`은 작업을 등록하고 기존 서버의 읽기 취소·회수와 내장 PG의 종료를 기다린다. 멈춘 DB를 APFS 복제하고 복제본에 원래 SHA와 DB 이름을 기록한다. 등록된 다른 작업까지 끝나야 새 서버를 시작한다. `Server/backups`는 기존 7일 보존 규칙을 따르며 독립 백업도 별도로 보관할 수 있다. 데이터·세션·자격이 함께 들어 있으므로 백업 대상에서도 전용 UID 또는 신뢰한 관리자만 읽을 수 있어야 한다.
- 이전 쌍으로 돌아가려면 `sudo /usr/bin/python3 -I "$managed" rollback`을 쓴다. 이 방법은 전환 뒤 데이터를 잃는다. 이관 호환성에 따른 앱만의 다운그레이드는 기존 [되돌리기 절차](README.md#이전-릴리스로-되돌리기)를 따른다.
- 장기 백업에서 복구하려면 supervisor와 모든 관리 작업을 멈추고 해당 DB의 Node·PG 프로세스가 실제로 종료됐는지 확인한다. 현재 active/previous 쌍과 원본은 보존한다. 같은 설치에서 만든 백업을 **새** `Server/db/<이름>`에 복제하고, 전용 UID·권한(디렉터리 0700, 비밀 0600), SHA의 릴리스와 백업 영수증을 대조한다. 서비스 중단 상태에서 원래 active를 previous로 보존하고 검증한 SHA·새 DB 디렉터리 쌍으로 active를 원자적으로 교체한다. 새 세대의 역할·가드 검증과 로그인·읽기 확인 후 복구를 마친다.
- 강제 종료나 관리 실패 시에는 `query-child.json`, `query-switch.json`, `maintenance/`의 미완료 기록이 자동으로 해제되지 않는다. 해당 작업·백업과 서버 로그를 보존하고, 자식과 해당 postmaster가 남아 있으면 정상 종료부터 한다. 중단 지점의 데이터를 검증하거나 위의 일치하는 쌍으로 복구한 뒤 해결된 기록만 보관 위치로 옮기고 supervisor를 재기동한다. `postmaster.pid`만 지워 복구를 진행해서는 안 된다.

승인된 세대에서 Issue 행 미리보기는 `Server/write-overlays/<generation>`의 임시 PostgreSQL을 쓴다. 원본 DB와 백업 밖의 이 경로는 전용 UID만 접근한다. 관리 요청은 세대를 닫아 새 미리보기를 막고, 실행 중 임대를 취소한다. 부모는 자식의 drained 응답, 정상 종료, 원본 PG 종료, 빈 세대 디렉터리 삭제까지 확인한 뒤 백업한다. 비정상 종료로 `query-child.json` 또는 임시 세대가 남으면 다시 열지 않는다. 오프라인 복구 시 기존 절차와 함께 해당 세대의 모든 postmaster가 종료됐는지 PID·실제 데이터 경로로 확인한 뒤 임시 데이터를 회수한다. 원본 DB에 임시 클러스터를 복사하지 않는다.
