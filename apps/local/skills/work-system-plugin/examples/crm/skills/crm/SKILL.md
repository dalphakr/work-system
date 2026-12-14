---
name: crm
description: Work System CRM의 .company 고객 프로필을 읽고 업데이트하거나, 고객과의 접촉 내용을 Activity에 기록한다.
---

# CRM 고객 파일

`.company/profile.json`을 고객 상태의 원본으로 삼는다. `notes.md`는 고객 메모다. 현재 프로젝트의 작업 폴더를 쓸 수 있으면 해당 파일을 직접 고친다. 원격 자료가 필요하면 호스트에서 볼 수 있는 파일만 조회한다.

고객 카드가 필요하면 호스트에서 읽은 이름·상태·담당자·루트 URI를 `plugin_crm_search_companies`에 넘긴다. 통화·미팅 등 고객과의 접촉을 기록해 달라는 요청에는 `plugin_crm_log_activity`를 쓴다. 확인한 고객의 현재 `.company` 루트 URI를 `resourceUri`에, 접촉 내용을 `note`에 넣는다. 구성원이 `Use Log activity from CRM?`에서 허용하면 고객 상세의 Activity에 작성자와 Agent가 함께 표시된다. 단계 기록에 사용하는 기존 `plugin_crm_set_stage`도 쓸 수 있다. 고객 상태 변경은 프로필에 저장한다.
