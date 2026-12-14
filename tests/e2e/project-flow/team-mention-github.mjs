// Extend the isolated project-flow GitHub fixture with one organization team.
const fetchGithub = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const teams = "/orgs/project-flow/teams";
  if (
    url.origin === "https://api.github.com" &&
    (init?.method ?? "GET") === "GET"
  ) {
    const team = { name: "Operations", slug: "ops" };
    if (url.pathname === teams) return Promise.resolve(Response.json([team]));
    if (url.pathname === `${teams}/ops`)
      return Promise.resolve(Response.json(team));
    if (url.pathname === `${teams}/ops/members`) {
      return Promise.resolve(Response.json([{ id: 711 }, { id: 712 }]));
    }
  }
  return fetchGithub(input, init);
};
