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

Anna가 마케팅팀 채널에 남은 광고비를 어디에 쓰면 좋을지 묻습니다. James는 금액을 제안하고 Mina는 언제부터 적용할지 묻습니다. 각 답글을 열면 그 아래에서 이어진 대화를 읽을 수 있습니다. 맨 아래에는 팀이 내린 결정과 이슈가 함께 보입니다.

<img src="assets/readme/spring-sale-thread-ko.webp" width="650" alt="마케팅팀의 예산 논의와 결정 사항에 붙은 이슈 MKT-001">

## 2. 팀에 공유하기 전에 AI와 계산해 봅니다

Anna는 James의 답글을 열고 **Write with AI**를 선택합니다. [로컬 Agent](https://work-system.dalpha.so/ko/docs/agents/local/)가 앞선 대화와 프로젝트 폴더의 기획서를 읽을 수 있습니다. 다음과 같이 요청해 보세요.

> `brief.md`를 읽어 줘. 유튜브에서 메타로 1,000달러를 옮기면 채널별 예산이 어떻게 달라지는지 표로 보여 줘. 변경 전후 합계도 확인해 줘. 파일은 아직 수정하지 마.

<img src="assets/readme/spring-sale-agent-ko.webp" width="650" alt="비공개 답글에 표시된 스레드와 기획서 열람 기록, 네 채널의 변경 전후 예산표">

작업 기록을 펼치면 Agent가 어떤 파일을 읽었는지, **Context**를 열면 어떤 대화를 전달받았는지 확인할 수 있습니다. 계산 결과는 **메타 13,000달러, 유튜브 2,500달러**입니다. 구글 8,000달러와 틱톡 6,500달러는 그대로입니다.

결론만 알리려면 원래 대화에 직접 답글을 남기면 됩니다. 계산 과정까지 보여주려면 **Make public**에서 **Thread and all replies**를 선택하세요. 해당 글 아래에서 따로 나눈 대화도 함께 공개됩니다. **Thread only**를 선택하면 Agent의 답변은 비공개로 남습니다.

<img src="assets/readme/share-work-log.webp" width="384" alt="공개할 글과 작업 기록의 범위를 선택하는 창">

명령어와 실행 결과, 파일 이름까지 공유할지 확인하세요. 작업 기록을 공개하지 않으려면 **Include work logs**를 해제하세요. [한번 공개한 글은 다시 비공개로 돌릴 수 없습니다.](https://work-system.dalpha.so/ko/docs/threads/private/)

## 3. 기획서와 광고 세트를 같은 이슈에서 수정합니다

팀은 남은 닷새 동안 예산을 옮기기로 합니다. Anna는 결정 사항을 적은 답글에서 **Create new issue**를 선택합니다. 새로 만든 이슈 `MKT-001`을 두 곳에서 각각 선택하세요.

1. **프로젝트 파일**에서 작업하려면 이슈 메뉴에서 **Set as current issue**를 선택합니다. 프로젝트 이름 옆의 이슈 번호를 확인하고 `brief.md`를 엽니다. 메타와 유튜브의 금액만 고쳐 저장합니다.
2. **Structured Data**에서는 사이드바 상단의 **Original**을 열어 같은 이슈를 선택합니다. 프로젝트의 Git 브랜치를 바꿔도 여기서 선택한 이슈는 그대로입니다.

![데이터베이스에서 원본과 예산 조정 이슈 MKT-001 중 하나를 선택하는 메뉴](assets/readme/spring-sale-branch-ko.webp)

닷새 동안 1,000달러를 옮기려면 **하루에 200달러**씩 조정해야 합니다. `public.ad_sets`에서 `youtube-prospecting`의 상태를 `active`에서 `paused`로 바꿉니다. 하루 예산은 200달러로 남겨 두세요. 기존 방문자를 대상으로 하는 `youtube-retargeting`은 하루 80달러로 계속 집행합니다.

메타에는 아래 두 행을 추가해 하루 200달러를 반씩 배정합니다.

| id | channel | name | status | daily_budget |
| --- | --- | --- | --- | ---: |
| `meta-reels-a` | Meta | Reels · Spring A | active | 100 |
| `meta-reels-b` | Meta | Reels · Spring B | active | 100 |

**Review changes**에서 **수정한 행 한 개와 추가한 행 두 개**가 보이는지 확인하세요. 아직은 이 기기에만 저장된 상태입니다. PR에 테이블을 넣으면 그 테이블에서 고친 행이 모두 포함되니 다른 작업이 섞이지 않았는지 살펴보세요.

## 4. 한 번에 검토를 요청합니다

이슈의 답글 작성란에서 **PR**을 선택합니다. **Changes**에서 `brief.md`를, **Data changes**에서 `ad_sets`를 선택하세요. 설명에는 하루 예산 합계가 맞는지, 기존 방문자 대상 광고는 계속 집행하는지 확인해 달라고 적습니다. [6단계의 차트](#6-하루-예산-합계를-확인합니다)도 설명에 넣을 수 있습니다.

**Private**을 해제하고 **Ready for review**를 선택한 뒤 전송합니다. Mina는 검토할 파일과 테이블 바로 위에서 처음 질문과 팀의 결정을 읽을 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-decision-ko-dark.png">
  <img width="100%" src="assets/readme/spring-sale-decision-ko.png" alt="MKT-001의 답글로 올라온 PR에 기획서 두 줄과 광고 세트 세 건의 변경이 함께 표시됩니다.">
</picture>

## 5. 요약과 실제 수정 내용을 대조합니다

Mina는 **Summary**에서 기획서와 데이터베이스의 변경 요약을 읽습니다. 기획서 요약에는 캠페인 전체 금액이, 데이터베이스 요약에는 하루 예산을 어떻게 나눴는지가 나옵니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-summary-ko-dark.png">
  <img width="100%" src="assets/readme/spring-sale-summary-ko.png" alt="기획서 7~10행을 인용한 요약과 하루 200달러를 재배분한 테이블 요약">
</picture>

요약에서 `brief.md`를 펼치면 이전 금액은 빨간색으로, 새 금액은 초록색으로 표시됩니다. 두 줄만 바뀌었고 합계는 여전히 30,000달러입니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-lines-ko-dark.png">
  <img width="100%" src="assets/readme/spring-sale-lines-ko.png" alt="메타는 12,000달러에서 13,000달러로, 유튜브는 3,500달러에서 2,500달러로 바뀌었습니다.">
</picture>

**Diff**에서 `ad_sets`를 열고 **Show all columns**를 선택하세요. 중지한 광고에 200달러가 남아 있고 상태만 바뀐 것을 볼 수 있습니다. 행에 댓글을 남기거나 특정 셀의 금액을 짚어 질문할 수 있습니다. **Add to review**로 댓글을 모은 뒤 리뷰를 전송해야 Anna가 볼 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-rows-ko-dark.png">
  <img width="100%" src="assets/readme/spring-sale-rows-ko.png" alt="Mina는 신규 고객 대상 광고만 중지한 것을 확인했습니다. 메타 광고 두 건에는 하루 100달러씩 배정했습니다.">
</picture>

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

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/spring-sale-query-ko-dark.png">
  <img width="100%" src="assets/readme/spring-sale-query-ko.png" alt="Markdown 본문에 표시된 MKT-001의 쿼리와 네 채널의 조회 결과, 막대 차트">
</picture>

쿼리 위에 이번 이슈 번호가 보이는지 확인하세요. 같은 쿼리도 PR 설명에서는 제출한 변경 사항을 포함해 계산하고, 일반 스레드에서는 원본을 조회합니다. 결과를 보려면 각자 해당 데이터에 접근할 권한이 있어야 합니다. [쿼리가 읽는 데이터의 범위](https://work-system.dalpha.so/ko/docs/data/queries/)

| 채널 | 변경 전 하루 예산 | 변경 후 하루 예산 |
| --- | ---: | ---: |
| 구글 | 564달러 | 564달러 |
| 메타 | 952달러 | 1,152달러 |
| 틱톡 | 520달러 | 520달러 |
| 유튜브 | 280달러 | 80달러 |
| **합계** | **2,316달러** | **2,316달러** |

하루 2,316달러씩 닷새 동안 11,580달러를 씁니다. 이미 집행한 18,420달러를 더해도 **총예산은 30,000달러로 유지됩니다.**

## 7. 병합 후 파일과 데이터가 모두 바뀌었는지 확인합니다

Mina는 검토한 버전을 승인합니다. 데이터베이스에서 검토를 필수로 지정했다면 작성자 외에 해당 데이터베이스의 다른 멤버가 Work System에서 데이터를 승인해야 합니다. GitHub에서 한 승인은 파일에만 적용됩니다.

필요한 승인을 받으면 Anna가 Work System에서 **Squash and merge**를 선택합니다. PR에 **Merged**, 데이터베이스에 **Applied to Workspace**가 표시되는지 확인하세요. 테이블의 **History**에는 누가 언제 변경을 적용했는지 남습니다. GitHub에서 파일부터 병합했다면 [아직 적용하지 않은 데이터가 있는지 확인하세요](https://work-system.dalpha.so/ko/docs/data/changes/).

나중에 광고를 왜 중지했는지 궁금해지면 PR 위의 `MKT-001`을 열어 보세요. 팀이 내린 결정과 처음 제안이 같은 대화에 남아 있습니다.

## 매주 예산을 조정한다면

예산을 자주 바꾸는 팀이라면 [전용 편집기](https://work-system.dalpha.so/ko/docs/plugins/build/)를 만들어 채널별 예산 옆에 지출과 광고비 대비 매출을 표시할 수 있습니다. 아래는 마케팅팀이 만든 Campaigns 플러그인 예시입니다. 팀원에게는 `spring-sale.campaign`이 파일 하나로 보이고, Git에는 폴더 안의 `campaign.json`과 `brief.md`가 각각 기록됩니다.

![Campaigns에서 변경한 두 금액과 각 채널의 지출, 광고비 대비 매출을 함께 보여줍니다.](assets/readme/spring-sale-campaign-ko.webp)

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [커스텀 파일 사용법](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)

[주요 기능으로 돌아가기](../README.ko.md#주요-기능) · [시작하기](../README.ko.md#시작하기)
