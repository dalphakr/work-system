import type { TranscriptionResult } from "./transcriptions.ts";

export type SourceTurn = {
  speaker: string;
  startMs: number;
  endMs: number;
  text: string;
  uncertain?: boolean;
};
type Reply = TranscriptionResult["turns"][number];
export type InputRow = [number, number, number, string];
export type Batch = {
  next: number;
  known: [number, number][];
  context: [number, InputRow][];
  turns: InputRow[];
  cut?: number[];
  recurring?: [string, number[]][];
  checkWords?: [number, string, string][];
  checkVoices?: [number, number, number][];
};
export type Edit = [string, string];
export type Assignment = { topic: number; topicTitle: string };
export type Plan = {
  title: string;
  assignments: Map<number, Assignment>;
  edits: Map<number, Edit[]>;
  speakers: Map<number, [number, number]>;
};
export const tokens = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
export const stem = (word: string) =>
  word
    .replace(
      /^(\p{Script=Hangul}{2,}?)(?:에서|에는|으로|부터|까지|을|를|이|가|은|는|도|에|의|와|과|로)$/u,
      "$1",
    )
    .replace(/^([a-z]{3,})ies$/u, "$1y")
    .replace(/^([a-z]{3,}[^ius])s$/u, "$1");
export const omit = new Set(
  (
    "a an the is are am be being been was were do does did doing done have has had having " +
    "can could may might must shall should will would if as because then than and but or so " +
    "to of for from by on at in into off with up out over about through under between before after " +
    "i me my we us our you your he she his her it its they them their this that these those there here " +
    "who which what when where why how any other some something anything all both each much more most " +
    "many few very only also just still quite really actually basically mostly even already again sort kind " +
    "go going get got want need like think mean say well now right sure yes no okay ok yeah uh um " +
    "네 예 음 아 제가 저희 우리 이번 그럼 그러면 일단 그거 이거 그냥 먼저 이제 지금 혹시"
  ).split(/\s+/u),
);
const acknowledgement =
  /^(?:[hm]+|u+h+|uhhuh|aha|okay|ok|yes|no|yeah|yep|nope|sure|right|네+|예+|응+|음+|아+|그래요|맞아요|嗯+|はい|oui|sí)$/iu;
export function backchannel(text: string) {
  const parts = tokens(text);
  return (
    !parts.length ||
    (parts.length <= 3 && parts.every((w) => acknowledgement.test(w)))
  );
}
function lexical(word: string) {
  return (
    word.length >= 2 &&
    !omit.has(word) &&
    !protectedWord.test(word) &&
    !acknowledgement.test(word) &&
    /\p{L}/u.test(word)
  );
}
export function terms(text: string) {
  return new Set(
    tokens(text)
      .map(stem)
      .filter((w) => w.length >= 2 && !omit.has(w) && !acknowledgement.test(w)),
  );
}
export const unsafe =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>\x60@[\]{}\\]|\*{2}|_{2}|~{2}|(?:https?|data|file|javascript|mailto):|www\.|(?:^|\s)[#*>~|]|(?:\p{L}|\d)\.(?:\p{L}{2,})(?:[/:?#.]|\s|$)/iu;
export const digits = (text: string): string[] =>
  text.match(/(?:[$€£¥₩+-]\s*)?\p{N}+(?:[.,:/-]\p{N}+)*(?:\s*[%$€£¥₩])?/gu) ??
  [];

// Small unpaired vocabularies provide candidates, never substitutions.
// Require anchors in two distinct clear turns, a unique sound match and
// a weak word in the right grammatical position. The model can abstain.
const domains = [
  [
    "app client server browser code database software release test version build deployment system network api 앱 서버 브라우저 코드 프로그램 소프트웨어 버전 시스템 기능 화면 개발 공개 업데이트 검사 테스트 설치 빌드 서비스 보안",
    "branch cache schema query column module deploy merge deployment release compile migrate restore export import 개발 검토 반영 배치 배포 출시 수정 구현 실행 병합 적용 검증 저장 설치 배정 생성 복구 전환 연결 연동 삭제",
  ],
  [
    "meeting agenda booking calendar invitation attendee conference schedule event 회의 일정 참석 달력 행사 예약 초대 시간 장소 안건",
    "briefing calendar conference schedule booking reserve confirm present arrange 공유 확인 예약 초대 발표 조정 참석 연기 준비 진행 신청 협의 변경 안내",
  ],
  [
    "message email newsletter customer subscriber notice campaign contact support 고객 메시지 공지 메일 수신 발신 소식 알림 문의 답변 상담 지원 배송",
    "delivery response contact attachment announcement mailing shipping issue reply 발송 전달 전송 답변 안내 첨부 공지 작성 배송 회신 등록 접수 발급 처리 게시",
  ],
  [
    "invoice price sales budget contract cost order finance payment expense account 금액 지출 예산 비용 매출 회계 대금 영수증 청구 결제 계약 정산 세금 주문",
    "invoice balance expense contract purchase estimate charge proposal statement 청구 결재 정산 제출 작성 계약 결제 구매 견적 발행 신고 회수 지급 요청",
  ],
].map(([anchors, words]) => ({
  anchors: new Set(anchors?.split(" ")),
  words: words?.split(" ") ?? [],
}));

function candidate(word: string, text: string, neighbors: Set<string>[]) {
  if (
    word.length < 2 ||
    word.length > 14 ||
    isName(text, word) ||
    !text.includes(word)
  )
    return;
  const korean = /^[가-힣]+$/u.test(word);
  if (
    korean &&
    !/^\s+(?:하|해|할|했|합)/u.test(
      text.slice(text.indexOf(word) + word.length),
    )
  )
    return;
  if (!korean && !/^[a-z]{5,}$/u.test(word)) return;
  const possible = new Set<string>();
  for (const { anchors, words } of domains) {
    if (words.includes(word)) return;
    let count = 0;
    const distinct = new Set<string>();
    for (const context of neighbors) {
      const found = [...context].filter((t) => anchors.has(t));
      if (found.length) count++;
      for (const t of found) distinct.add(t);
    }
    if (count < 2 || distinct.size < 2) continue;
    for (const target of words) {
      if (!nearby(word, target) || protectedWord.test(target)) continue;
      if (korean) {
        // The final consonant and the initial vowel group must agree.
        const sound = (s: string) => {
          const v = Math.floor((s.charCodeAt(0) - 44032) / 28) % 21;
          return [1, 5, 10, 11, 15].includes(v) ? 1 : v;
        };
        const tail = (s: string) => (s.charCodeAt(s.length - 1) - 44032) % 28;
        if (sound(word) !== sound(target) || tail(word) !== tail(target))
          continue;
      }
      possible.add(target);
    }
  }
  if (possible.size === 1) return [...possible][0];
}

const personalAnswer = /\b(?:i|we)\b|제가|저는|저희|할게요|하겠습니다/iu;
const ownership = /\b(?:i|we|my|our)\b|제가|저는|저희|담당/iu;
const addressed = /\b(?:you|your)\b|부탁|주실 수|해주|해 주|언제|가능/iu;
const response =
  /^(?:yes|no|sure|actually|but|of course|i|we)\b|^(?:네|예|제가|저는|저희|아니요|그런데)/iu;
function namedReply(text: string) {
  return (
    !backchannel(text) &&
    !/[?？؟]\s*$/u.test(text) &&
    (response.test(clean(text.trim())) || personalAnswer.test(text))
  );
}

// The name must address the participant. A name embedded in another word
// or mentioned in a third-person question is insufficient.
function namesPerson(text: string, name: string) {
  const question = text.trim().normalize("NFKC").toLowerCase();
  const index = question.indexOf(name);
  if (index < 0 || (index && !/[\s,，]$/u.test(question.slice(0, index))))
    return false;
  const rest = question.slice(index + name.length);
  return /^(?:님|씨)?\s*[,，:?!？]/u.test(rest) || /^(?:님|씨)\s/u.test(rest);
}

function roleWitness(rows: InputRow[], i: number) {
  const answer = rows[i],
    question = rows[i - 1];
  if (
    !answer ||
    !question ||
    answer[2] ||
    question[2] ||
    question[1] !== answer[1] ||
    !personalAnswer.test(answer[3]) ||
    !namedReply(answer[3])
  )
    return;
  const subject = new Set([...terms(question[3])].filter(lexical));
  const reply = new Set([...terms(answer[3])].filter(lexical));
  const explicit =
    response.test(answer[3]) &&
    [...subject].filter((w) => reply.has(w)).length >= 2;
  const candidates = new Map<number, number>();
  for (const [id, v, weak, text] of rows.slice(Math.max(i - 9, 0), i - 1)) {
    if (weak || v === answer[1] || !ownership.test(text)) continue;
    const shared = [...terms(text)].filter(lexical);
    // A short challenge can omit the subject. Require the answer to
    // independently echo the question and an earlier first-person claim.
    if (
      (addressed.test(question[3]) &&
        shared.filter((w) => subject.has(w)).length >= 2) ||
      (explicit &&
        shared.some((w) => w.length >= 3 && reply.has(w) && !subject.has(w)))
    )
      candidates.set(v, id);
  }
  if (candidates.size === 1) return [...candidates][0];
}

const sound = (s: string) =>
  s
    .replace(/\s/gu, "")
    .replace(/ph/gu, "f")
    .replace(/(?:sh|ch)/gu, "s")
    .replace(/e$/u, "");

// Keep both ends of a split word. Inside it, allow one extra consonant
// after grouping labial stops and the dental/alveolar sounds.
function splitSound(joined: string, word: string) {
  if (joined.slice(0, 2) !== word.slice(0, 2)) return false;
  const consonants = (s: string) =>
    s
      .replace(/c(?=[eiy])|[tz]/gu, "s")
      .replace(/b/gu, "p")
      .replace(/[aeiouy]/gu, "");
  const a = consonants(joined),
    b = consonants(word);
  if (Math.min(a.length, b.length) < 4 || a.at(-1) !== b.at(-1)) return false;
  const [left, right] = changedSpan(a, b);
  return left.length + right.length <= 1;
}

const disputed =
  /\b(?:no|not|never|cannot|unless|instead|rather|sorry|correction|actually|i mean|i meant|unknown|inaudible|named|called|name is)\b|n['’]t\b|정정|아니|금지|마세요|않/iu;

// Only literal lower-case words in the same utterance. Never join across
// punctuation, numbers, a name or part of an identifier.
function phrasesIn(text: string) {
  const spans = new Set<string>();
  let prev: RegExpExecArray | undefined;
  for (const m of text.matchAll(
    /(?<!\S)[a-z]{3,}(?:['’]s)?(?=[.,?!]?(?:\s|$))/gu,
  )) {
    if (!lexical(m[0]) || /^(?:every|either|neither|another)$/u.test(m[0]))
      continue;
    spans.add(m[0]);
    if (prev && text.slice(prev.index + prev[0].length, m.index) === " ")
      spans.add(`${prev[0]} ${m[0]}`);
    prev = m;
  }
  return spans;
}

// Compare the preceding verb, modifier or preposition across articles.
function preceding(text: string, span: string) {
  const at = text.indexOf(span);
  if (at < 0 || at !== text.lastIndexOf(span)) return;
  return /(?:^|\s)([a-z]+) (?:a |an |the )?$/iu
    .exec(text.slice(0, at))?.[1]
    ?.toLowerCase();
}

function phraseHint(
  [id, voice, weak, text]: InputRow,
  rows: InputRow[],
): Edit | undefined {
  if (disputed.test(text) || /\p{N}/u.test(text)) return;
  const close = rows.filter(([i]) => i !== id && Math.abs(i - id) <= 8);
  if (!weak && !close.some(([, v, w]) => v === voice && w)) return;
  const neighbors = close.map((row) => ({ row, spans: phrasesIn(row[3]) }));
  const evidence = new Map<string, InputRow[]>();
  for (const { row, spans } of neighbors) {
    if (row[2] || disputed.test(row[3])) continue;
    for (const span of spans) {
      if (/['’]/u.test(span)) continue;
      const hits = evidence.get(span) ?? [];
      hits.push(row);
      evidence.set(span, hits);
    }
  }
  let hint: Edit | undefined;
  for (const from of phrasesIn(text)) {
    const [left, right] = from.split(" ");
    if (!left || !right || text.indexOf(from) !== text.lastIndexOf(from))
      continue;
    const before = preceding(text, from);
    const repeats = neighbors.filter(({ spans }) => spans.has(from));
    // A recognition flag may be missing on a close echo of the same question.
    // An independent use of the original wording is counterevidence.
    if (
      repeats.length > 1 ||
      (!weak && !repeats.length) ||
      repeats.some(
        ({ row: [i, v, w, s] }) =>
          v !== voice ||
          Math.abs(id - i) > 3 ||
          !!weak === !!w ||
          disputed.test(s) ||
          !before ||
          before !== preceding(s, from),
      )
    )
      continue;
    const joined = left + right;
    for (const [to, hits] of evidence) {
      if (hits.length < 2 || !hits.some((t) => t[1] === voice) || to === from)
        continue;
      const [first, second] = to.split(" ");
      if (!first) continue;
      const loose = !second && joined !== to;
      if (
        second &&
        (second !== right ||
          sound(first) !== sound(left) ||
          /[sc]h/u.test(first) !== /[sc]h/u.test(left))
      )
        continue;
      if (
        loose &&
        (!repeats.length || !splitSound(joined.replace(/['’]/gu, ""), to))
      )
        continue;
      const frame = before && hits.some((t) => preceding(t[3], to) === before);
      // A noisy join needs both the same grammatical position in a clear
      // turn and independent context. A weak turn can only supply context.
      if (loose && !frame) continue;
      if (loose || !frame) {
        const anchors = [...terms(text.replace(from, ""))].filter(lexical);
        if (
          !neighbors.some(
            ({ row, spans }) =>
              (loose || !row[2]) &&
              spans.has(to) &&
              !disputed.test(row[3]) &&
              anchors.some((w) => terms(row[3]).has(w)),
          )
        )
          continue;
      }
      if (hint) return;
      hint = [from, to];
    }
  }
  return hint;
}

export function hints(batch: Batch) {
  const vocab = new Map<string, number>();
  const phrases = new Map<string, number[]>();
  const names = new Map<string, InputRow | null>();
  for (const row of batch.turns) {
    const [, , weak, text] = row;
    if (weak) continue;
    for (const word of terms(text)) vocab.set(word, (vocab.get(word) ?? 0) + 1);
    const normalized = text.normalize("NFKC").toLowerCase();
    const parts = Array.from(normalized.matchAll(/[\p{L}\p{N}]+/gu));
    for (const [i, token] of parts.entries()) {
      const prev = parts[i - 1];
      if (
        !prev ||
        normalized.slice(prev.index + prev[0].length, token.index).trim()
      )
        continue;
      const left = stem(prev[0]),
        w = stem(token[0]);
      if (!lexical(w) || !lexical(left) || left === w) continue;
      const phrase = `${left} ${w}`;
      if (phrase.length > 32) continue;
      const ids = phrases.get(phrase) ?? [];
      if (ids.at(-1) !== row[0]) ids.push(row[0]);
      phrases.set(phrase, ids);
    }
    const name = introduced(text);
    if (name) {
      const prior = names.get(name);
      names.set(
        name,
        prior === undefined || prior?.[1] === row[1] ? row : null,
      );
    }
  }
  const cues: [string, number[]][] = [];
  for (const [phrase, ids] of phrases) {
    if (ids.length < 2) continue;
    const [left, right] = phrase.split(" ");
    const prior = cues.at(-1);
    if (
      prior?.[0].endsWith(` ${left}`) &&
      prior[1][0] === ids[0] &&
      prior[0].length + phrase.length < 40
    ) {
      prior[0] += ` ${right}`;
      prior[1] = [...new Set([...prior[1], ...ids])].sort((a, b) => a - b);
    } else cues.push([phrase, ids]);
  }
  if (cues.length)
    batch.recurring = cues
      .slice(0, 5)
      .map(([text, ids]) => [text, ids.slice(-4)]);
  for (const [i, row] of batch.turns.entries()) {
    const [id, voice, weak, text] = row;
    const phrase =
      (batch.checkWords?.length ?? 0) < 4 && phraseHint(row, batch.turns);
    if (phrase) {
      batch.checkWords ??= [];
      batch.checkWords.push([id, ...phrase]);
    } else if (weak && (batch.checkWords?.length ?? 0) < 4) {
      const neighbors = batch.turns
        .filter((t) => !t[2] && Math.abs(t[0] - id) <= 8)
        .map((t) => terms(t[3]));
      for (const word of tokens(text)) {
        if (
          !lexical(word) ||
          vocab.has(stem(word)) ||
          (/^[a-z]+$/u.test(word) && word.length < 4)
        )
          continue;
        const matches = [...vocab].filter(
          ([w, n]) =>
            n >= 2 &&
            lexical(w) &&
            (!/^[a-z]+$/u.test(w) || w.length >= 4) &&
            nearby(word, w),
        );
        if (matches.length > 1) continue;
        const match = matches[0]?.[0] ?? candidate(word, text, neighbors);
        if (!match || sound(word) === sound(match)) continue;
        batch.checkWords ??= [];
        batch.checkWords.push([id, word, match]);
        break;
      }
    }
    const previous = batch.turns[i - 1];
    if (
      previous &&
      !weak &&
      !previous[2] &&
      namedReply(text) &&
      /[?？؟]\s*$/u.test(previous[3]) &&
      (batch.checkVoices?.length ?? 0) < 4
    ) {
      const addressedNames = [...names].filter(([name]) =>
        namesPerson(previous[3], name),
      );
      const intro = addressedNames[0]?.[1];
      const owner =
        addressedNames.length === 0
          ? roleWitness(batch.turns, i)
          : addressedNames.length === 1 &&
              intro &&
              intro[0] < previous[0] &&
              intro[1] !== voice &&
              intro[1] !== previous[1]
            ? ([intro[1], intro[0]] as const)
            : undefined;
      if (owner) {
        batch.checkVoices ??= [];
        batch.checkVoices.push([id, owner[0], owner[1]]);
      }
    }
  }
}

// Apply only literal, unique spans. A bad edit leaves the original message
// intact. Model output is never interpreted as markdown, a URL or a command.
function edit(text: string, edits: Edit[]) {
  const spans = edits
    .map(([from, to]) => ({ from, to, at: text.indexOf(from) }))
    .sort((a, b) => b.at - a.at);
  let limit = text.length;
  let out = text;
  for (const { from, to, at } of spans) {
    if (
      !from ||
      at < 0 ||
      text.lastIndexOf(from) !== at ||
      at + from.length > limit ||
      unsafe.test(to)
    )
      return text;
    out = out.slice(0, at) + to + out.slice(at + from.length);
    limit = at;
  }
  out = out.trim();
  return out && out.length <= 16384 && !unsafe.test(out) ? out : text;
}

function clean(text: string) {
  const rest = text.replace(
    /^(?:(?:um+|uh+|음+)\s*[,，…]\s*)+|^(?:(?:um+|uh+|음+)\s+){2,}/iu,
    "",
  );
  if (
    text === rest ||
    !/\S\s+\S/u.test(rest) ||
    /^(?:(?:um+|uh+|hmm+|yes|no|nope|actually|sorry|i mean|correction)\b|네|예|아니|정정|응|다시)/iu.test(
      rest,
    )
  )
    return text;
  return rest.replace(/^[a-z]/u, (c) => c.toUpperCase());
}

// Keep claims, punctuation that changes intent, and the order of facts.
// Contractions and hesitation marks are spelling, not new content.
function canonical(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/’/gu, "'")
    .replace(/\b(?:um+|uh+)\b[,]?/gu, "")
    .replace(/(^|\s)음+\s*,/gu, "$1")
    .replace(/\bi'm\b/gu, "i am")
    .replace(/\b(i|we)'d like\b/gu, "$1 would like")
    .replace(/\b(i|we),\s*(?=\1\b)/gu, "")
    .replace(/하겠습니다(?=\s|[.?!,]|$)/gu, "할게요")
    .replace(/했습니다(?=\s|[.?!,]|$)/gu, "했어요")
    .replace(/합니다(?=\s|[.?!,]|$)/gu, "해요")
    .replace(/않았습니다(?=\s|[.?!,]|$)/gu, "않았어요")
    .replace(/\bcan't\b/gu, "cannot")
    .replace(/\bwon't\b/gu, "will not")
    .replace(/n't\b/gu, " not")
    .replace(/'ll\b/gu, " will")
    .replace(/'re\b/gu, " are")
    .replace(/'ve\b/gu, " have")
    .replace(/(?<=\p{Script=Hangul})\s+(?=\p{Script=Hangul})/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
// Only presence matters. Matching the last Sino-Korean numeral before a unit
// avoids rescanning a compound number from each syllable.
export const protectedWord =
  /\p{N}|\b(?:i|we|you|they|my|our|your|mine|his|her|not|no|never|unless|before|after|until|without|must|should|may|might|cannot|can|could|will|would|if|when|only|except|don't|isn't|won't|yes|maybe|approve|reject|cancel|defer|hold|today|tomorrow|yesterday|next|last|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december|am|pm|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|[a-z]+ty|hundred|thousand|million|billion)\b|[월화수목금토일]요일|오늘|내일|어제|다음|이번|오전|오후|승인|취소|정정|절대|보류|아니|말아|마세요|않|못|없|금지|지만|기한|까지|하면|라면|경우|전에|이후|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|[일이삼사오육칠팔구십백천만억])\s*(?:개|일|시|분|원|명|건|주|달|월|년)/iu;

function changedSpan(a: string, b: string) {
  let start = 0,
    end = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return [
    a.slice(start, a.length - end),
    b.slice(start, b.length - end),
  ] as const;
}
function nearby(a: string, b: string) {
  if (!a || !b || a.length > 24 || b.length > 24) return false;
  const hangul = /^[가-힣]+$/u;
  if (hangul.test(a) && hangul.test(b)) {
    const first = (s: string) => Math.floor((s.charCodeAt(0) - 44032) / 588);
    const vowel = (s: string) =>
      Math.floor((s.charCodeAt(s.length - 1) - 44032) / 28) % 21;
    return (
      a.length >= 2 &&
      a.length <= 5 &&
      a.length === b.length &&
      first(a) === first(b) &&
      vowel(a) === vowel(b)
    );
  }
  if (!/^[a-z ]+$/u.test(a + b)) return false;
  const x = sound(a),
    y = sound(b);
  if (x.length < 3 || x[0] !== y[0]) return false;
  const [old, next] = changedSpan(x, y);
  return (
    Math.max(old.length, next.length) <=
    Math.min(2, Math.floor(x.length * 0.35))
  );
}

export function improve(
  id: number,
  turn: SourceTurn,
  turns: SourceTurn[],
  plan: Plan,
  prior: Reply[],
) {
  const raw = turn.text;
  const edits = plan.edits.get(id);
  const base = clean(raw);
  if (!edits?.length) return base;
  const proposal = clean(edit(raw, edits));
  if (
    proposal === base ||
    !proposal ||
    /[?？]/u.test(raw) !== /[?？]/u.test(proposal) ||
    JSON.stringify(digits(raw)) !== JSON.stringify(digits(proposal))
  )
    return base;
  const a = canonical(base),
    b = canonical(proposal);
  if (!a || !b) return base;
  if (a === b) return proposal;
  // Isolate the content change after accounting for conversational style.
  // Similar sounds can be wrong even if the true word occurs only once.
  let [old, next] = changedSpan(a, b);
  if (/^[a-z ]*$/u.test(old + next)) {
    const x = a.split(" "),
      y = b.split(" ");
    while (x.length && x[0] === y[0]) {
      x.shift();
      y.shift();
    }
    while (x.length && x.at(-1) === y.at(-1)) {
      x.pop();
      y.pop();
    }
    old = x.join(" ");
    next = y.join(" ");
    if (old.includes(" ") || next.includes(" ") || sound(old) === sound(next)) {
      // Recheck the actual proposal against original speech in the assigned
      // topic. Hints alone never authorize an edit or a second change.
      if (
        edits.length !== 1 ||
        turn.speaker === "unknown" ||
        plan.speakers.has(id)
      )
        return base;
      const topic = plan.assignments.get(id)?.topic;
      const rows: InputRow[] = [];
      for (const [i, group] of plan.assignments) {
        const t = turns[i];
        if (!t || group.topic !== topic || plan.speakers.has(i)) continue;
        rows.push([
          i,
          Number(t.speaker === turn.speaker),
          t.uncertain || t.speaker === "unknown" ? 1 : 0,
          t.text,
        ]);
      }
      const hint = phraseHint([id, 1, turn.uncertain ? 1 : 0, raw], rows);
      return hint && proposal === clean(edit(raw, [hint])) ? proposal : base;
    }
  }
  if (protectedWord.test(old) || protectedWord.test(next) || !nearby(old, next))
    return base;
  if (isName(raw, old) || isName(proposal, next)) return base;
  const target = plan.assignments.get(id)?.topic;
  let witnesses = 0,
    context = 0;
  for (let j = 0; j < turns.length; j++) {
    if (
      j === id ||
      (plan.assignments.get(j)?.topic ?? prior[j]?.topic) !== target
    )
      continue;
    const other = turns[j];
    if (!other || other.uncertain) continue;
    if (Math.abs(j - id) <= 8) context++;
    const source = canonical(other.text);
    if (source.includes(old)) return base;
    if (source.includes(next)) witnesses++;
  }
  // Without a literal witness, require a flagged recognition, an active
  // surrounding discussion and enough unchanged language on the line.
  const inferred =
    turn.uncertain &&
    context >= 2 &&
    old.length <= a.length * 0.35 &&
    edits.length === 1;
  if (witnesses < (turn.uncertain ? 1 : 2) && !inferred) return base;
  if (/^[가-힣]+$/u.test(next) && proposal.includes(`${next} 하`))
    return proposal.replace(`${next} 하`, `${next}하`);
  return proposal;
}

function isName(text: string, word: string) {
  const at = text.toLowerCase().indexOf(word);
  if (at < 0) return false;
  return (
    /^[A-Z]/u.test(text.slice(at)) ||
    /(?:저는|제가|제 이름은|이름은)\s*$/u.test(text.slice(0, at)) ||
    /^(?:\s*(?:씨|님|선생|대표|팀장)|입니다|예요|이에요)/u.test(
      text.slice(at + word.length),
    )
  );
}

function introduced(text: string) {
  return (
    /(?:^|[.,!?]\s*|(?:저는|제가|전)\s+)([가-힣]{2,4}?)(?:입니다|이에요|예요)(?=$|[.,!?\s])/u.exec(
      text,
    )?.[1] ??
    /\b(?:I am|I'm|I’m|This is|My name is) (\p{Lu}[\p{Ll}\p{M}]{1,24})(?=$|[.,!?])/u.exec(
      text,
    )?.[1]
  )?.toLowerCase();
}
export function repair(
  id: number,
  turns: SourceTurn[],
  voices: number[],
  plan: Plan,
  batch: Batch,
) {
  const proposed = plan.speakers.get(id);
  if (!proposed) return;
  const [voice, anchor] = proposed;
  const original = turns[id],
    witness = turns[anchor];
  if (
    !original ||
    !witness ||
    backchannel(original.text) ||
    id === anchor ||
    plan.speakers.has(anchor) ||
    witness.uncertain ||
    voice === voices[id]
  )
    return;
  const target = turns[voices.indexOf(voice)]?.speaker;
  if (!target || !/^(?:s[1-9]\d{0,3}|[a-z])$/u.test(target)) return;
  const prev = turns[id - 1];
  const direct =
    prev &&
    !prev.uncertain &&
    /[?？؟]\s*$/u.test(prev.text) &&
    original.startMs - prev.endMs >= -350 &&
    original.startMs - prev.endMs < 9000 &&
    !/[?？؟]\s*$/u.test(original.text);
  const answer = namedReply(original.text);
  const self = introduced(original.text);
  if (voices[anchor] !== voice && !(direct && anchor === id - 1)) return;
  // Names are evidence inside the dialogue only. Never assign a name,
  // member, personal microphone identity or a previously unseen voice.
  const candidates = new Set<number>();
  const nearbyVoices = new Set<number>();
  let corroboration = 0;
  for (let j = 0; j < turns.length; j++) {
    const t = turns[j],
      key = voices[j];
    if (
      !t ||
      key === undefined ||
      t.uncertain ||
      j === id ||
      plan.speakers.has(j) ||
      t.speaker === "unknown"
    )
      continue;
    if (Math.abs(id - j) <= 8) {
      nearbyVoices.add(key);
      if (key === voice) corroboration++;
    }
    const name = introduced(t.text);
    if (
      name &&
      (name === self ||
        (direct && answer && j < id - 1 && namesPerson(prev.text, name)))
    )
      candidates.add(key);
  }
  if (candidates.size)
    return candidates.size === 1 &&
      candidates.has(voice) &&
      (self || voice !== voices[id - 1])
      ? target
      : undefined;
  if (
    direct &&
    answer &&
    !self &&
    !original.uncertain &&
    batch.checkVoices?.some(
      ([row, who, proof]) => row === id && who === voice && proof === anchor,
    )
  )
    return target;
  if (
    direct &&
    answer &&
    !self &&
    nearbyVoices.size === 2 &&
    corroboration >= 2 &&
    voice !== voices[id - 1] &&
    (original.speaker === "unknown" || voices[id] === voices[id - 1]) &&
    /(?:\b(?:you|your)\b|부탁|줄 수 있|주실 수|해 주|해주|준비됐|언제|가능)/iu.test(
      prev.text,
    ) &&
    personalAnswer.test(original.text)
  )
    return target;
  // A cut in mid-sentence can split one participant across two voices.
  // Require the model to cite one of two bracketing, matching observations.
  const after = turns[id + 1];
  if (
    !self &&
    prev &&
    after &&
    (anchor === id - 1 || anchor === id + 1) &&
    !prev.uncertain &&
    !after.uncertain &&
    voices[id - 1] === voice &&
    voices[id + 1] === voice &&
    Math.abs(original.startMs - prev.endMs) < 600 &&
    Math.abs(after.startMs - original.endMs) < 600 &&
    !/[.!?。！？]$/u.test(prev.text.trim()) &&
    !/[.!?。！？]$/u.test(original.text.trim()) &&
    /^[a-z]|^(?:그리고|그래서|그런데|하지만)/u.test(original.text) &&
    !answer
  )
    return target;
}
