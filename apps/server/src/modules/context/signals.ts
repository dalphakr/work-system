// Retrieval cues only. Always retain the sentence as written, including
// modality and negation. A proposal or refused approval grants no authority.
export const tentative =
  /\b(?:proposal|proposed|suggest\w*|tentative|unconfirmed|not (?:yet )?(?:approved|accepted|decided|confirmed)|rejected|declined|denied)\b|제안|가안|미확정|미승인|보류|반려|불허|거절|기각|검토(?:만|\s*중)|(?:승인|결정|확정|허가|채택)(?:을|이|은)?\s*(?:하|되)?지\s*(?:않|못)|(?:승인|결정|확정|허가|채택)(?:된|한|받은)?\s*(?:건|것|바|적|사항)?(?:이|은)?\s*(?:아니|없|안\s*됐|못\s*했)|(?:안|못)\s*(?:하기로|하겠|했)|(?:할까요|할까|어떨까요|하면 어떨|하는 게 어때)/iu;
export const constraint =
  /\b(?:forbidden|never|must not|do not|don't|cannot|not allowed|prohibited|constraint\w*)\b|금지|절대|불가(?!피)|제약|안전\s*수칙|허락\s*없이|승인\s*없이|(?:면|서[는도]?|도)\s*안\s*(?:돼|되|됩|될|됐|됨)|지\s*(?:마(?:세요|요|십시|라)?|말(?:아|고|자|기|도|도록)?|않도록)|하지\s*않기|허용하지\s*않/iu;
export const revision =
  /\b(?:replaced?|reversed?|supersed\w*|revok\w*|withdraw\w*|cancel(?:led|ed)?|instead|switched?|changed?|no longer|correction)\b|철회|취소|번복|대체|변경|정정|대신|바꿔|바꾸|바뀌|바뀐|순서(?:를|가|는)?\s*(?:뒤집|조정)|먼저.{0,60}(?:그다음|이후|나중|다음에|후에)|(?:이제|앞으로)부터/iu;
export const commitment =
  /\b(?:decision|decided|choose|chose|adopt|selected|chosen|agreed|approved|confirmed|final|must|requirement|objective|goal|purpose|non-negotiable)\b|선택|채택|결정|확정|합의|승인|반드시|요구\s*사항|목표|목적|하기로|기로\s*(?:했|합|함|해)|정했|정합시다|(?:으로|로)\s*(?:가자|갑시다|진행)|(?:해|아|어)\s*주(?:세요|십시오|시기)|(?:해야|어야|아야)\s*(?:합|한|해|돼|되)|(?:합|갑|씁|봅|립)시다/iu;
export const workState =
  /\b(?:done|completed?|shipped|verified|validated|blocked|remaining|open question|still need|in progress|pending|todo|next steps?|unresolved|follow-up)\b|완료|검증|시험\s*결과|진행\s*중|하고\s*있|미해결|남은|후속|끝났|근거|재배정/iu;
