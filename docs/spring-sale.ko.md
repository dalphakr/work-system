# 기획서와 데이터베이스의 광고 예산을 한 PR에서 검토하기

[Work System 주요 기능](../README.ko.md#주요-기능) · [English](spring-sale.md)

봄 세일이 닷새 남았습니다. James가 **유튜브 광고 예산 1,000달러를 메타로 옮기자**고 제안합니다. Anna는 기획서를 고치고, Mina는 광고를 계획대로 집행해도 예산을 넘지 않는지 확인합니다.

기획서에는 **캠페인 전체 예산**이, 데이터베이스에는 **광고 세트별 하루 예산**이 적혀 있습니다. 팀이 두 숫자를 어떻게 맞춰 보고 한 풀 리퀘스트(PR)에서 검토하는지 살펴보세요.

<details>
<summary>예시 파일과 데이터로 직접 따라 해 보기</summary>

[연습용 프로젝트에 로컬 폴더를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)하고 기본 브랜치에 아래 내용으로 `brief.md`를 준비하세요.

```markdown
# 봄 세일 광고 예산

캠페인 총예산 30,000달러

| 채널 | 예산(달러) |
| --- | ---: |
| Meta | 12,000 |
| Google | 8,000 |
| TikTok | 6,500 |
| YouTube | 3,500 |
| 합계 | 30,000 |
```

연습용 데이터베이스에 [`public.ad_sets` 테이블과 예시 행 여덟 개](https://work-system.dalpha.so/ko/docs/data/tables/)를 만드세요. 예시 데이터는 별도 이슈에서 먼저 원본에 반영해 두세요. 그래야 이번 PR에는 예산을 조정한 세 행만 표시됩니다. 이슈 번호는 화면의 `MKT-001`과 다를 수 있습니다.

파일만 바꿔 보고 싶다면 [첫 PR 만들기](https://work-system.dalpha.so/ko/docs/start/first-change/)를 따라 해 보세요.

</details>

## 1. 예산을 얼마나 옮길지 논의합니다

Anna가 남은 예산을 어디에 쓰면 좋을지 묻습니다. 왼쪽에서 James가 1,000달러를 옮기자고 제안한 답글을 열어 보세요. 오른쪽에 Mina가 덧붙인 조건이 보입니다. 기존 방문자 대상 광고는 계속해야 한다는 겁니다. 언제부터 바꿀지 묻는 글은 왼쪽 원래 스레드에 남아 있습니다.

![왼쪽 스레드에서는 예산과 일정을 함께 논의합니다. 오른쪽에는 예산을 옮기자는 제안과 그 아래 달린 답글만 열었습니다.](assets/readme/thread-replies-ko.png)

## 2. 팀에 공유하기 전에 AI와 계산해 봅니다

Anna는 James의 답글을 열고 **Write with AI**를 선택합니다. [로컬 Agent](https://work-system.dalpha.so/ko/docs/agents/local/)가 앞선 대화와 프로젝트 폴더의 기획서를 읽을 수 있습니다. 다음과 같이 요청해 보세요.

> `brief.md`를 읽어 줘. 유튜브에서 메타로 1,000달러를 옮기면 채널별 예산이 어떻게 달라지는지 표로 보여 줘. 변경 전후 합계도 확인해 줘. 파일은 아직 수정하지 마.

![왼쪽은 팀원이 채널에 올린 제안입니다. 오른쪽 비공개 스레드에서 Agent가 기획서를 읽고 변경 전후의 예산을 비교합니다.](assets/readme/private-agent-ko.png)

작업 기록을 펼치면 Agent가 어떤 파일을 읽었는지, **Context**를 열면 어떤 대화를 전달받았는지 확인할 수 있습니다. 계산 결과는 **메타 13,000달러, 유튜브 2,500달러**입니다. 구글 8,000달러와 틱톡 6,500달러는 그대로입니다.

결론만 알리려면 원래 대화에 직접 답글을 남기면 됩니다. 계산 과정까지 보여주려면 **Make public**에서 **Thread and all replies**를 선택하세요. 해당 글 아래에서 따로 나눈 대화도 함께 공개됩니다. **Thread only**를 선택하면 Agent의 답변은 비공개로 남습니다.

![팀의 논의와 비공개 대화 위에 공개 범위를 고르는 창이 열려 있습니다. 답글과 작업 기록을 포함할지 각각 정할 수 있습니다.](assets/readme/sharing-options-ko.png)

명령어와 실행 결과, 파일 이름까지 공유할지 확인하세요. 작업 기록을 공개하지 않으려면 **Include work logs**를 해제하세요. [한번 공개한 글은 다시 비공개로 돌릴 수 없습니다.](https://work-system.dalpha.so/ko/docs/threads/private/)

## 3. 기획서와 광고 세트를 같은 이슈에서 수정합니다

팀은 남은 닷새 동안 예산을 옮기기로 합니다. Anna는 결정 사항을 적은 답글에서 **Create new issue**를 선택합니다. 새로 만든 이슈 `MKT-001`을 두 곳에서 각각 선택하세요.

1. **프로젝트 파일**에서 작업하려면 이슈 메뉴에서 **Set as current issue**를 선택하세요. 프로젝트 이름 아래에 이슈 번호가 보입니다. `brief.md`에서 메타는 `13,000`으로, 유튜브는 `2,500`으로 고쳐 저장합니다.
2. **Structured Data**에서는 사이드바 상단의 **Original**을 열어 같은 이슈를 선택합니다. 프로젝트의 Git 브랜치를 바꿔도 여기서 선택한 이슈는 그대로입니다.

닷새 동안 1,000달러를 옮기려면 **하루에 200달러**씩 조정해야 합니다. `public.ad_sets`에서 `youtube-prospecting`의 상태를 `active`에서 `paused`로 바꿉니다. 하루 예산은 200달러로 남겨 두세요. 기존 방문자를 대상으로 하는 `youtube-retargeting`은 하루 80달러로 계속 집행합니다.

메타에는 아래 두 행을 추가해 하루 200달러를 반씩 배정합니다.

| id | channel | name | status | daily_budget |
| --- | --- | --- | --- | ---: |
| `meta-reels-a` | Meta | Reels · Spring A | active | 100 |
| `meta-reels-b` | Meta | Reels · Spring B | active | 100 |

**Review changes**에서 **수정한 행 한 개와 추가한 행 두 개**가 보이는지 확인하세요. 아직은 이 기기에만 저장된 상태입니다. PR에 테이블을 넣으면 그 테이블에서 고친 행이 모두 포함되니 다른 작업이 섞이지 않았는지 살펴보세요.

![테이블 위에 이 기기에만 저장된 변경 세 건이 표시됩니다. 초록색 두 행은 새 광고이고 주황색 셀은 중지한 광고의 상태입니다.](assets/readme/local-changes.png)

## 4. 한 번에 검토를 요청합니다

이슈의 답글 작성란에서 **PR**을 선택합니다. **Changes**에서 `brief.md`를, **Data changes**에서 `ad_sets`를 선택하세요. 설명에는 하루 예산 합계가 맞는지, 기존 방문자 대상 광고는 계속 집행하는지 확인해 달라고 적습니다. [6단계의 차트](#6-하루-예산-합계를-확인합니다)도 설명에 넣을 수 있습니다.

**Private**을 해제하고 **Ready for review**를 선택해 전송하세요. `MKT-001` 아래에 답글로 올라온 PR을 분할 화면으로 엽니다. 왼쪽에는 이슈가 남습니다. 오른쪽 **Files changed**에 `brief.md`가, **Data changes**에 `ad_sets`가 있는지 확인하세요.

![왼쪽 이슈의 PR 답글을 오른쪽에 열어 기획서와 광고 세트 변경이 한 건에 담겼는지 확인합니다.](assets/readme/review-request-ko.png)

## 5. 요약과 실제 수정 내용을 대조합니다

[워크스페이스 모델](https://work-system.dalpha.so/ko/docs/agents/models/)을 연결해 두면 **Summary** 탭에서 요약을 읽을 수 있습니다. Mina는 첫 번째 요약에서 기획서의 두 금액을 확인하고, 아래 **Workspace**에서 하루 예산을 어떻게 나눴는지 봅니다.

![기획서 7~10행을 인용한 요약과 데이터베이스의 하루 예산 200달러를 어떻게 나눴는지 설명한 요약이 보입니다.](assets/readme/change-groups-ko.png)

요약에서 `brief.md`를 펼치면 이전 금액은 빨간색으로, 새 금액은 초록색으로 표시됩니다. 두 줄만 바뀌었고 합계는 여전히 30,000달러입니다.

![PR 요약에서 기획서의 변경 전후 금액을 펼쳐 본 화면입니다. 바로 아래에는 데이터베이스에서 예산을 어떻게 조정했는지 나옵니다.](assets/readme/pr-summary-lines-ko.png)

**Diff**에서 `ad_sets`를 엽니다. `active`에서 `paused`로 바뀐 행이 `youtube-prospecting`인지 확인하세요. 광고 세트 전체를 두고 질문하려면 **Comment on row**를 선택하고, 값 하나만 짚으려면 해당 셀에 댓글을 답니다. **Add to review**로 댓글을 모은 뒤 검토를 전송해야 Anna가 볼 수 있습니다.

![상태를 바꾼 행 바로 아래에 검토자의 댓글이 달려 있고 그 아래에는 새로 추가한 두 행이 보입니다.](assets/readme/row-comments-ko.png)

기존 광고가 계속 집행되는지도 확인해 보세요. **Structured Data**에서 `ad_sets`를 열고 왼쪽 위 메뉴에서 **Original**과 **Open pull requests** 아래의 `MKT-001`을 번갈아 선택합니다. 변경안에서 새 광고 두 개에 각각 100달러가 배정됐고 `youtube-retargeting`은 여전히 80달러인지 확인하세요.

![원본 여덟 행이 보이는 테이블 옆에서 Original과 검토 중인 MKT-001을 선택할 수 있습니다.](assets/readme/select-issue-ko.png)

## 6. 하루 예산 합계를 확인합니다

모든 행을 더하면 중지한 광고의 200달러가 합계에 한 번 더 들어갑니다. `status = 'active'`인 행만 합산하세요. PR 설명에 아래 내용을 붙여 넣으면 제안한 예산을 차트로 확인할 수 있습니다.

````markdown
```sql channel_budget
SELECT channel, sum(daily_budget) AS daily_total
FROM public.ad_sets
WHERE status = 'active'
GROUP BY channel
ORDER BY channel
```

{% bar_chart data="channel_budget" x="channel" y="daily_total" title="채널별 하루 예산(달러)" /%}
````

![쿼리를 펼친 화면에서 SQL과 채널별 합계 네 개, 막대 차트를 함께 확인합니다.](assets/readme/query-block-ko.png)

차트 위의 `channel_budget`을 누르면 SQL과 채널별 합계가 펼쳐집니다. 이슈 번호를 확인하세요. PR에는 제출한 변경 사항이 반영됩니다. 일반 스레드에도 같은 내용을 붙여 넣고 두 창을 나란히 열면 원본과 비교할 수 있습니다. 결과를 보려면 각자 데이터베이스에 접근할 권한이 있어야 합니다. [쿼리가 읽는 데이터의 범위](https://work-system.dalpha.so/ko/docs/data/queries/)

![왼쪽 스레드와 오른쪽 PR에 같은 쿼리를 넣었습니다. 메타의 하루 예산은 952달러에서 1,152달러로 늘고 유튜브는 280달러에서 80달러로 줄었습니다.](assets/readme/compare-budgets-ko.png)

| 채널 | 변경 전 하루 예산 | 변경 후 하루 예산 |
| --- | ---: | ---: |
| 구글 | 564달러 | 564달러 |
| 메타 | 952달러 | 1,152달러 |
| 틱톡 | 520달러 | 520달러 |
| 유튜브 | 280달러 | 80달러 |
| **합계** | **2,316달러** | **2,316달러** |

하루 2,316달러씩 닷새 동안 11,580달러를 씁니다. 이미 집행한 18,420달러를 더해도 **총예산은 30,000달러로 유지됩니다.**

기획서의 총예산을 드래그해 댓글로 검산을 요청할 수도 있습니다. 파일 옆에 그 댓글을 열고 Agent에게 계산을 맡겨 보세요. 어느 금액을 두고 나눈 대화인지 강조 표시로 확인할 수 있습니다.

![왼쪽 기획서에 총예산이 강조돼 있습니다. 오른쪽에는 그 금액에 대한 동료의 질문과 Agent가 하루 예산을 바탕으로 계산한 결과가 보입니다.](assets/readme/file-discussion-ko.png)

## 7. 병합 후 파일과 데이터가 모두 바뀌었는지 확인합니다

Mina는 검토한 버전을 승인합니다. 데이터베이스에서 검토를 필수로 지정했다면 작성자 외에 해당 데이터베이스의 다른 멤버가 Work System에서 데이터를 승인해야 합니다. GitHub에서 한 승인은 파일에만 적용됩니다.

필요한 승인을 받으면 Anna가 Work System에서 **Squash and merge**를 선택합니다. PR에 **Merged**, 데이터베이스에 **Applied to Workspace**가 표시되는지 확인하세요. 테이블의 **History**에는 누가 언제 변경을 적용했는지 남습니다. GitHub에서 파일부터 병합했다면 [아직 적용하지 않은 데이터가 있는지 확인하세요](https://work-system.dalpha.so/ko/docs/data/changes/).

나중에 광고를 왜 중지했는지 궁금해지면 PR 위의 `MKT-001`을 열어 보세요. 팀이 내린 결정과 처음 제안이 같은 대화에 남아 있습니다.

## 매주 예산을 조정한다면

예산을 자주 바꾸는 팀이라면 [전용 편집기](https://work-system.dalpha.so/ko/docs/plugins/build/)를 만들어 채널별 예산 옆에 지출과 광고비 대비 매출을 표시할 수 있습니다. 아래는 마케팅팀이 만든 Campaigns 플러그인 예시입니다. 팀원에게는 `spring-sale.campaign`이 파일 하나로 보이고, Git에는 폴더 안의 `campaign.json`과 `brief.md`가 각각 기록됩니다.

![Campaigns에서 변경한 두 금액과 각 채널의 지출, 광고비 대비 매출을 함께 보여줍니다.](assets/readme/spring-sale-campaign-ko.webp)

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [커스텀 파일 사용법](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)

[주요 기능으로 돌아가기](../README.ko.md#주요-기능) · [시작하기](../README.ko.md#시작하기)
