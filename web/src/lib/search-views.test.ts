import assert from "node:assert/strict";
import { test } from "node:test";
import { inView } from "./search-views";

const k = (query: string, source: "manual" | "ours" | "market", exact = false, category = "Other") => ({ query, source, exact, category, demand: 10, best: null });
const all = [
  k("ubuntu", "ours", true),
  k("nocodb", "ours", true, "Storage"),
  k("microsoft edge", "ours", true),
  k("twenty crm production", "ours"),
  k("node-red", "manual"),
  k("screen recorder", "manual"),
  k("postgresql", "market", false, "Storage"),
];
const words = (hidePlumbing: boolean, withNames: boolean) => all.filter((x) => inView(x, "words", { hidePlumbing, withNames })).map((x) => x.query);

test("One word lists single words from every source, hyphens included", () => {
  assert.deepEqual(words(false, false), ["ubuntu", "nocodb", "node-red", "postgresql"]);
});

test("it adds our templates' exact names, not their link variants", () => {
  assert.deepEqual(words(false, true), ["ubuntu", "nocodb", "microsoft edge", "node-red", "postgresql"]);
});

test("hiding databases keeps our own templates", () => {
  assert.deepEqual(words(true, true), ["ubuntu", "nocodb", "microsoft edge", "node-red"]);
});
