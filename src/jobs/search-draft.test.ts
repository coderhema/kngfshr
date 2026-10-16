import { describe, expect, it } from "vitest";

import { filterEcho } from "../messages.js";
import { mergeSearchQuery, parseSearchText } from "./constraints.js";
import { buildStudentSearch } from "./search.js";
import {
  acceptsOffer,
  advanceSearch,
  applyOffer,
  commandFromDraft,
  emptyDraft,
  parseStoredDraft,
  pickOffer,
  takeOffer,
  type SearchDraft,
} from "./search-draft.js";

const NOW = 1_700_000_000_000;

function queryOf(draft: SearchDraft): string {
  return buildStudentSearch(mergeSearchQuery(commandFromDraft(draft), null)).query;
}

describe("advanceSearch", () => {
  it("keeps a startup flag after YC is stripped from the role", () => {
    const turn = advanceSearch("YC startup software engineer", null, NOW);
    expect(turn.action).toBe("search");
    if (turn.action !== "search") return;
    expect(turn.draft.role).toBe("software engineer");
    expect(turn.draft.startupOnly).toBe(true);
    expect(mergeSearchQuery(commandFromDraft(turn.draft), null).startupOnly).toBe(true);
    const place = advanceSearch("in London", turn.draft, NOW);
    expect(place.action).toBe("search");
    if (place.action !== "search") return;
    expect(place.draft.startupOnly).toBe(true);
    const next = advanceSearch("Google software engineer", place.draft, NOW);
    expect(next.action).toBe("search");
    if (next.action !== "search") return;
    expect(next.draft.startupOnly).toBe(false);
    const stored = parseStoredDraft(JSON.stringify(turn.draft), NOW);
    expect(stored?.startupOnly).toBe(true);
  });

  it("keeps Goldman Sachs and data analytics while any role and all locations stay open", () => {
    const first = advanceSearch("internships at Goldman Sachs", null, NOW);
    expect(first.action).toBe("search");
    if (first.action !== "search") return;
    expect(first.draft).toMatchObject({ company: "Goldman Sachs", type: "internship", stage: "internship" });
    const draft = first.draft;

    const anyRole = advanceSearch("Any role", draft, NOW);
    expect(anyRole.action).toBe("search");
    if (anyRole.action !== "search") return;
    expect(anyRole.draft.roleOpen).toBe(true);
    expect(anyRole.draft.company).toBe("Goldman Sachs");
    expect(queryOf(anyRole.draft)).not.toMatch(/any role/i);

    const pickAll = advanceSearch("Just pick all that match", anyRole.draft, NOW);
    expect(pickAll.action).toBe("search");
    if (pickAll.action !== "search") return;

    const menu = advanceSearch("Okay do that", pickAll.draft, NOW);
    expect(menu.action).toBe("menu");
    if (menu.action !== "menu") return;
    expect(menu.text).toContain("Goldman Sachs");

    const chosen = advanceSearch("1", menu.draft, NOW);
    expect(chosen.action).toBe("search");
    if (chosen.action !== "search") return;
    expect(chosen.draft.role).toBe("data analytics");
    expect(chosen.draft.roleOpen).toBe(false);

    const places = advanceSearch("Search all locations", chosen.draft, NOW);
    expect(places.action).toBe("search");
    if (places.action !== "search") return;
    expect(places.draft.company).toBe("Goldman Sachs");
    expect(places.draft.role).toBe("data analytics");
    expect(places.draft.locationOpen).toBe(true);
    expect(places.draft.location).toBe("");
    const query = queryOf(places.draft);
    expect(query).toMatch(/data analytics/i);
    expect(query).toMatch(/goldman sachs/i);
    expect(query).not.toMatch(/all locations|any role|\bsearch\b/i);
    expect(buildStudentSearch(mergeSearchQuery(commandFromDraft(places.draft), null)).countryCode).toBeUndefined();
  });

  it("routes more like this and new search through the same search turn", () => {
    const draft = emptyDraft(NOW);
    draft.company = "Goldman Sachs";
    draft.role = "data analytics";
    draft.type = "internship";
    draft.location = "Lagos";
    draft.asked = true;
    const more = advanceSearch("More like this", draft, NOW);
    expect(more.action).toBe("search");
    if (more.action !== "search") return;
    expect(more.draft.type).toBe("internship");
    expect(more.draft.role).toBe("data analytics");
    expect(more.draft.company).toBe("Goldman Sachs");

    const fresh = advanceSearch("new search", more.draft, NOW);
    expect(fresh.action).toBe("ask");
    if (fresh.action !== "ask") return;
    expect(fresh.draft.role).toBe("");
    expect(fresh.draft.company).toBe("");
    expect(fresh.draft.pending).toBe("role");

    const open = emptyDraft(NOW);
    open.company = "Goldman Sachs";
    open.type = "internship";
    open.asked = true;
    const menu = advanceSearch("Okay do that", open, NOW);
    expect(menu.action).toBe("menu");
    if (menu.action !== "menu") return;
    const named = advanceSearch("Data analytics", menu.draft, NOW);
    expect(named.action).toBe("search");
    if (named.action !== "search") return;
    expect(named.draft.role).toBe("data analytics");
  });

  it("reruns the remembered search for 'look for new jobs'", () => {
    const draft = emptyDraft(NOW);
    draft.role = "frontend developer";
    draft.location = "lagos";
    draft.type = "internship";
    draft.asked = true;
    const turn = advanceSearch("look for new jobs", draft, NOW);
    expect(turn.action).toBe("search");
    if (turn.action !== "search") return;
    expect(turn.draft.type).toBe("job");
    expect(turn.draft.company).toBe("");
    expect(turn.draft.role).toBe("frontend developer");
  });

  it("drops the old employer when a new role and place start a new search", () => {
    const draft = emptyDraft(NOW);
    draft.company = "Bloomberg";
    draft.role = "data analytics";
    draft.asked = true;
    const turn = advanceSearch("frontend internship in Lagos", draft, NOW);
    expect(turn.action).toBe("search");
    if (turn.action !== "search") return;
    expect(turn.draft.company).toBe("");
    expect(turn.draft.role).toBe("frontend");
  });

  it("takes a yes to the remote offer, and nothing else", () => {
    const draft = emptyDraft(NOW);
    draft.role = "frontend";
    draft.location = "lagos";
    draft.offer = "remote";
    expect(acceptsOffer("Yes!")).toBe(true);
    expect(acceptsOffer("ok 👍")).toBe(true);
    expect(acceptsOffer("yes submit")).toBe(false);
    const widened = takeOffer(draft, NOW);
    expect(widened?.remote).toBe(true);
    expect(widened?.location).toBe("remote");
    expect(widened?.offer).toBeNull();
    expect(takeOffer(emptyDraft(NOW), NOW)).toBeNull();
  });

  it("forgets a stored employer that is really a sentence", () => {
    const stored = parseStoredDraft(JSON.stringify({ company: "I said Bloomberg Go their boards their open", role: "frontend" }), NOW);
    expect(stored?.company).toBe("");
    expect(stored?.role).toBe("frontend");
  });

  it("drops a role stored as the employer and keeps one coherent search", () => {
    const remembered = {
      ...emptyDraft(NOW),
      role: "data scientist",
      location: "UK",
      country: "GB",
      company: "SWE",
      type: "job" as const,
      asked: true,
    };
    const stored = parseStoredDraft(JSON.stringify(remembered), NOW);
    expect(stored?.company).toBe("");
    expect(filterEcho(mergeSearchQuery(commandFromDraft(stored ?? emptyDraft(NOW)), null))).toBe(
      "Looking for: Data scientist · UK · job",
    );
    expect(filterEcho(mergeSearchQuery(commandFromDraft(remembered), null))).not.toMatch(/\bSWE\b/);

    const intern = advanceSearch("Search for any SWE role for interns", remembered, NOW);
    expect(intern.action).toBe("search");
    if (intern.action !== "search") return;
    expect(intern.draft).toMatchObject({
      role: "software engineer",
      company: "",
      location: "UK",
      country: "GB",
      stage: "internship",
      roleOpen: false,
      locationOpen: false,
    });
    expect(filterEcho(mergeSearchQuery(commandFromDraft(intern.draft), null))).toBe(
      "Looking for: Software engineer · UK · internship",
    );

    const anyRole = advanceSearch("any role", intern.draft, NOW);
    expect(anyRole.action).toBe("search");
    if (anyRole.action !== "search") return;
    expect(anyRole.draft.roleOpen).toBe(true);
    expect(anyRole.draft.role).toBe("");

    for (const phrase of ["worldwide", "in any", "any location"]) {
      const opened = advanceSearch(phrase, intern.draft, NOW);
      expect(opened.action, phrase).toBe("search");
      if (opened.action !== "search") continue;
      expect(opened.draft.locationOpen, phrase).toBe(true);
      expect(opened.draft.location, phrase).toBe("");
      expect(opened.draft.country, phrase).toBeNull();
    }

    const bare = advanceSearch("any", intern.draft, NOW);
    expect(bare.action).toBe("search");
    if (bare.action !== "search") return;
    expect(bare.draft.roleOpen).toBe(true);
    expect(bare.draft.location).toBe("UK");
  });

  it("reads finance and tech firms as a sector, and yes pls takes the first offer", () => {
    expect(parseSearchText("Look for other UK finance and Tech firms with job openings")).toMatchObject({
      company: "",
      role: "",
      industry: "finance and tech",
      location: "UK",
      country: "GB",
      type: "job",
    });
    expect(acceptsOffer("yes pls")).toBe(true);
    expect(acceptsOffer("sure")).toBe(true);
    const draft = emptyDraft(NOW);
    draft.company = "Bloomberg";
    draft.location = "UK";
    draft.country = "GB";
    draft.type = "internship";
    draft.offer = "sector";
    draft.offers = ["sector", "worldwide", "watch"];
    expect(pickOffer(draft, "Yes pls")).toBe("sector");
    expect(applyOffer(draft, "sector", NOW)).toMatchObject({
      company: "",
      industry: "finance and tech",
      location: "UK",
      country: "GB",
      type: "internship",
      offer: null,
    });
    expect(pickOffer(draft, "watch for new ones")).toBe("watch");
    expect(applyOffer(draft, "watch", NOW)?.hold).toMatch(/watch for new ones/i);
    expect(pickOffer(draft, "worldwide")).toBe("worldwide");
    expect(applyOffer(draft, "worldwide", NOW)).toMatchObject({
      company: "Bloomberg",
      location: "",
      country: null,
      locationOpen: true,
    });
  });

  it("asks once when nothing is usable, then a wildcard searches", () => {
    const asked = advanceSearch("any jobs?", null, NOW);
    expect(asked.action).toBe("ask");
    if (asked.action !== "ask") return;
    const again = advanceSearch("all", asked.draft, NOW);
    expect(again.action).toBe("search");
    expect(again.action === "search" ? again.draft.roleOpen : false).toBe(true);
  });
});
