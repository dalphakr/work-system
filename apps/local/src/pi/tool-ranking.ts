import type { AgentTool } from "@earendil-works/pi-agent-core";

// Keep vocabulary local. Neither a second catalog nor a list of names is
// included in the model prompt. Korean stems also match attached particles.
const vocabulary = {
  location: ["위치", "어디"],
  context: ["맥락", "문맥", "컨텍스트"],
  workspace: ["워크스페이스", "작업공간"],
  project: ["프로젝트"],
  channel: ["채널"],
  member: ["멤버", "구성원", "회원"],
  thread: ["스레드", "쓰레드", "원글", "게시글", "메시지", "글", "post"],
  reply: ["답글", "댓글", "replies"],
  issue: ["이슈", "업무", "할일", "task", "tasks"],
  due: ["기한", "마감", "deadline"],
  assignee: ["담당", "배정"],
  pull: ["pr", "풀리퀘스트"],
  review: ["검토", "리뷰"],
  merge: ["병합"],
  branch: ["브랜치"],
  file: ["파일"],
  attachment: ["첨부"],
  data: ["데이터"],
  table: ["테이블"],
  query: ["쿼리", "질의"],
  plugin: ["플러그인"],
  github: ["깃허브", "깃헙"],
  slack: ["슬랙"],
  notion: ["노션"],
  search: ["검색", "찾", "find"],
  get: ["조회", "읽", "가져", "read"],
  list: ["목록", "리스트"],
  create: ["생성", "만들", "작성", "새로"],
  update: ["수정", "변경", "edit"],
  delete: ["삭제", "제거", "remove"],
};
const aliases = new Map<string, string>();
for (const [term, variants] of Object.entries(vocabulary))
  for (const variant of variants) aliases.set(variant, term);

function words(text: string) {
  const parts =
    text
      .normalize("NFKC")
      .replaceAll("GitHub", "github")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return parts.map((word) => {
    if (/^[가-힣]/.test(word)) {
      for (const [stem, term] of aliases)
        if (word.startsWith(stem)) return term;
    }
    return aliases.get(word) ?? word;
  });
}

function mentions(list: string[], term: string) {
  if (list.includes(term)) return 1;
  if (term.length < 3) return 0;
  if (list.some((word) => word === `${term}s` || `${word}s` === term)) return 1;
  return list.some(
    (word) =>
      word.length >= 3 && (word.startsWith(term) || term.startsWith(word)),
  )
    ? 0.5
    : 0;
}

const noise = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "to",
  "in",
  "my",
  "is",
  "i",
  "am",
  "and",
]);

export function rankTools(tools: readonly AgentTool[], query: string) {
  if (query === "*") return tools.map((candidate) => ({ candidate, score: 1 }));
  const exact = tools.find((candidate) => candidate.name === query);
  if (exact) return [{ candidate: exact, score: 1 }];
  // An unavailable qualified name must not load unrelated tools from the
  // same server simply because they also start with mcp__server__.
  if (/^mcp__\S+__\S+$/i.test(query)) {
    const prefix = query.toLowerCase();
    return tools
      .filter(({ name }) => name.toLowerCase().startsWith(prefix))
      .map((candidate) => ({ candidate, score: 1 }));
  }
  // "Where" signals a location query, but occurs in unrelated English prose.
  const terms = new Set(words(query).filter((word) => !noise.has(word)));
  if (terms.delete("where")) terms.add("location");
  if (!terms.size) return [];
  return tools
    .map((candidate) => {
      const name = words(candidate.name);
      const label =
        candidate.label === candidate.name ? [] : words(candidate.label);
      // Rank on parameter names locally, never on values, examples or defaults.
      const properties =
        "properties" in candidate.parameters
          ? candidate.parameters.properties
          : undefined;
      const fields =
        properties && typeof properties === "object"
          ? words(Object.keys(properties).join(" "))
          : [];
      const about = words(candidate.description);
      let score = 0;
      for (const term of terms)
        score += Math.max(
          4 * mentions(name, term),
          3 * mentions(fields, term),
          2 * mentions(label, term),
          mentions(about, term),
        );
      return { candidate, score, length: name.length };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.length - b.length);
}
