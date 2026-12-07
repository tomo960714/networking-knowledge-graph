import { describe, expect, it } from "vitest";
import { DEFAULT_AFTER_LOGIN, decideRoute, safeNextPath } from "@/lib/auth/routing";
import {
  findCompanyDuplicates, findPersonDuplicates, linkedInKey, normalizeCompanyName,
  normalizePersonName, websiteKey,
} from "@/lib/duplicates";
import {
  ancestorPath, buildTaskTree, descendantIds, parentIds, validParentOptions, visibleRows,
} from "@/lib/tasks/tree";
import { connectableKinds, describeRelationship, groupByCounterpart, orient, typeOptions } from "@/lib/relationships/describe";
import type { RelationshipRow, RelationshipTypeRow } from "@/lib/db/database.types";

describe("auth routing", () => {
  it("the default destination after signing in is the dashboard", () => {
    expect(DEFAULT_AFTER_LOGIN).toBe("/dashboard");
  });

  it.each([
    // Valid return paths (deep links) are kept unchanged — never replaced by the dashboard.
    ["/people?selected=1", "/people?selected=1"],
    ["/people?selected=x&note=y", "/people?selected=x&note=y"],
    ["/tasks", "/tasks"],
    ["/companies", "/companies"],
    ["/network", "/network"],
    ["/dashboard", "/dashboard"],
    ["/people/00000000-0000-4000-8000-000000000001/prepare", "/people/00000000-0000-4000-8000-000000000001/prepare"],
    ["/reauthenticated", "/reauthenticated"],
    // Invalid or missing ones fall back to the dashboard.
    ["//evil.example/x", "/dashboard"],
    ["/\\evil.example", "/dashboard"],
    ["https://evil.example", "/dashboard"],
    ["javascript:alert(1)", "/dashboard"],
    ["/login", "/dashboard"],
    ["", "/dashboard"],
    [undefined, "/dashboard"],
  ])("safeNextPath(%s) → %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it("redirects signed-out requests for app pages to /login with a return path", () => {
    expect(decideRoute({ pathname: "/people", search: "?selected=x", authenticated: false })).toEqual({
      type: "redirect", to: "/login?next=%2Fpeople%3Fselected%3Dx",
    });
    expect(decideRoute({ pathname: "/", search: "", authenticated: false })).toEqual({ type: "redirect", to: "/login" });
    expect(decideRoute({ pathname: "/dashboard", search: "", authenticated: false })).toEqual({
      type: "redirect", to: "/login?next=%2Fdashboard",
    });
    expect(decideRoute({ pathname: "/people/abc/prepare", search: "", authenticated: false })).toEqual({
      type: "redirect", to: "/login?next=%2Fpeople%2Fabc%2Fprepare",
    });
  });

  it("lets signed-out users reach /login and sends signed-in users away from it", () => {
    expect(decideRoute({ pathname: "/login", search: "", authenticated: false })).toEqual({ type: "continue" });
    expect(decideRoute({ pathname: "/login", search: "", authenticated: true })).toEqual({ type: "redirect", to: "/dashboard" });
    // Signed-in users reach every app page directly; nothing is redirected to the dashboard.
    for (const pathname of ["/dashboard", "/tasks", "/companies", "/people", "/people/abc/prepare", "/network", "/reauthenticated"]) {
      expect(decideRoute({ pathname, search: "?selected=x", authenticated: true })).toEqual({ type: "continue" });
    }
  });

  it("lets signed-out Server Action calls reach the action (which answers \"signed out\")", () => {
    expect(decideRoute({ pathname: "/people", search: "?selected=x", authenticated: false, serverAction: true })).toEqual({ type: "continue" });
    expect(decideRoute({ pathname: "/login", search: "", authenticated: false, serverAction: true })).toEqual({ type: "continue" });
    expect(decideRoute({ pathname: "/login", search: "", authenticated: true, serverAction: true })).toEqual({ type: "continue" });
    expect(decideRoute({ pathname: "/people", search: "", authenticated: false, serverAction: false }).type).toBe("redirect");
  });
});

describe("task tree", () => {
  const tasks = [
    { id: "r", name: "Root", parent_id: null },
    { id: "b", name: "beta", parent_id: "r" },
    { id: "a", name: "Alpha", parent_id: "r" },
    { id: "g", name: "Grandchild", parent_id: "a" },
    { id: "o", name: "Orphan", parent_id: "missing" },
  ];

  it("builds a name-sorted forest; orphans become roots", () => {
    const forest = buildTaskTree(tasks);
    expect(forest.map((n) => n.task.id)).toEqual(["o", "r"]);
    expect(forest[1].children.map((n) => n.task.id)).toEqual(["a", "b"]);
    expect(forest[1].children[0].children[0].depth).toBe(2);
  });

  it("excludes the task and its descendants from parent options", () => {
    expect([...descendantIds(tasks, "r")].sort()).toEqual(["a", "b", "g"]);
    expect(validParentOptions(tasks, "a").map((t) => t.id).sort()).toEqual(["b", "o", "r"]);
  });

  it("shows expanded rows only, or matches with their ancestors when searching", () => {
    const forest = buildTaskTree(tasks);
    expect(visibleRows(forest, new Set()).map((r) => r.node.task.id)).toEqual(["o", "r"]);
    expect(visibleRows(forest, new Set(["r"])).map((r) => r.node.task.id)).toEqual(["o", "r", "a", "b"]);
    const search = visibleRows(forest, new Set(), "grand");
    expect(search.map((r) => [r.node.task.id, r.isMatch])).toEqual([["r", false], ["a", false], ["g", true]]);
  });

  it("computes ancestor paths and parent ids", () => {
    expect(ancestorPath(tasks, "g")).toEqual(["Root", "Alpha", "Grandchild"]);
    expect([...parentIds(tasks)].sort()).toEqual(["a", "missing", "r"]);
  });
});

describe("duplicate detection (advisory)", () => {
  it("normalizes names and URLs", () => {
    expect(normalizeCompanyName("ACME, Inc.")).toBe("acme");
    expect(normalizeCompanyName("Példa Kft.")).toBe("pelda");
    expect(normalizeCompanyName("Group")).toBe("group"); // never strips to empty
    expect(normalizePersonName("Lovelace,  Ada")).toBe(normalizePersonName("ada lovelace"));
    expect(websiteKey("https://www.Acme.com/about?x=1")).toBe("acme.com");
    expect(websiteKey("not a url")).toBeNull();
    expect(linkedInKey("https://de.linkedin.com/in/Ada-L/?trk=x")).toBe("ada-l");
    expect(linkedInKey("https://linkedin.com/company/acme")).toBeNull();
  });

  it("finds companies with the same name or website, excluding itself", () => {
    const companies = [
      { id: "1", name: "Acme Ltd", website: null },
      { id: "2", name: "Other", website: "https://acme.com" },
      { id: "3", name: "Acme Labs", website: null },
    ];
    const matches = findCompanyDuplicates(companies, { name: "acme inc", website: "http://www.acme.com/" });
    expect(matches.map((m) => [m.entry.id, m.reasons])).toEqual([["1", ["name"]], ["2", ["website"]]]);
    expect(findCompanyDuplicates(companies, { id: "1", name: "Acme" })).toEqual([]);
  });

  it("finds people with the same name or LinkedIn profile", () => {
    const people = [{ id: "1", name: "Ada Lovelace", linkedin_url: "https://www.linkedin.com/in/ada" }];
    expect(findPersonDuplicates(people, { name: "Lovelace Ada" })).toHaveLength(1);
    expect(findPersonDuplicates(people, { name: "Grace", linkedin_url: "https://linkedin.com/in/ADA/" })[0].reasons).toEqual(["linkedin"]);
    expect(findPersonDuplicates(people, { name: "Grace Hopper" })).toEqual([]);
  });
});

describe("relationship presentation", () => {
  const type = (key: string, name: string, s: string | null, t: string | null, directed = true) =>
    ({ id: key, key, name, owner_id: null, is_directed: directed, source_kind: s, target_kind: t }) as RelationshipTypeRow;
  const types = [
    type("works_at", "Works at", "person", "company"),
    type("introduced_me_to", "Introduced me to", "person", "person"),
    type("knows", "Knows", "person", "person", false),
    type("potential_application", "Potential application", "task", "company"),
    type("custom", "Advises", null, null),
  ];

  it("offers only types valid for the pair, with allowed directions", () => {
    const fromCompanyToPerson = typeOptions(types, "company", "person");
    expect(fromCompanyToPerson.map((o) => [o.type.key, o.directions])).toEqual([
      ["custom", ["outgoing", "incoming"]],
      ["works_at", ["incoming"]],
    ]);
    const personPerson = typeOptions(types, "person", "person");
    expect(personPerson.find((o) => o.type.key === "introduced_me_to")?.directions).toEqual(["outgoing", "incoming"]);
    expect(personPerson.find((o) => o.type.key === "knows")?.directions).toEqual(["outgoing"]);
    expect(typeOptions(types, "task", "task")).toEqual([]);
    expect(connectableKinds("task")).toEqual(["company", "person"]);
    expect(connectableKinds("person")).toEqual(["task", "company", "person"]);
  });

  it("orients and describes relationships from either side", () => {
    const ada = { id: "ada", kind: "person" as const };
    const bob = { id: "bob", kind: "person" as const };
    expect(orient(ada, bob, "incoming")).toMatchObject({ source_id: "bob", target_id: "ada" });
    const rel = {
      id: "r", source_id: "bob", source_kind: "person", target_id: "ada", target_kind: "person",
      type_id: "introduced_me_to", custom_label: "at conference", is_directed: true,
    } as RelationshipRow;
    const byId = new Map(types.map((t) => [t.id, t]));
    expect(describeRelationship(rel, "ada", byId)).toMatchObject({ counterpartId: "bob", arrow: "in", label: "Introduced me to · at conference" });
    expect(describeRelationship(rel, "bob", byId).arrow).toBe("out");
    const groups = groupByCounterpart([describeRelationship(rel, "ada", byId), describeRelationship({ ...rel, id: "r2" }, "ada", byId)]);
    expect(groups.get("bob")).toHaveLength(2);
  });
});
