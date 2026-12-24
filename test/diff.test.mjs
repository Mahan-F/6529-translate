import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareSnapshots, formatJson, formatText, readSnapshot } from "../tools/diff.mjs";

const base = {
  commit: "a".repeat(40),
  source: { "demo.back": "Back", "demo.color": "Color", "demo.count": "{count} birds" },
  target: { "demo.back": "Zurück", "demo.color": "Farbe", "demo.count": "{count} Vögel" },
  context: { purpose: "A fictional garden", notes: { "demo.back": "Returns to the garden" } },
  manifest: { source: "en-US", locales: { "de-DE": { status: "draft" }, "en-GB": { status: "draft", inherits: "en-US" } } },
};
const compare = (before, after, locale = "de-DE") => compareSnapshots({
  catalog: "header-search",
  locale,
  from: { ...base, ...before },
  to: { ...base, commit: "b".repeat(40), ...after },
});
const find = (report, id) => report.changes.find((change) => change.id === id);

test("identical snapshots report zero changes, not missing data", () => {
  const report = compare({}, structuredClone(base));
  assert.equal(report.status, "unchanged");
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.changes, []);
  assert.deepEqual(report.context, []);
  assert.deepEqual(report.counts, {
    english: { from: 3, to: 3, added: 0, removed: 0, changed: 0 },
    reviewCandidates: 0,
    englishAndTranslation: 0,
    englishInherited: 0,
    englishUntranslated: 0,
    translationOnly: 0,
    overridesAdded: 0,
    overridesRemoved: 0,
    inheritedIds: { from: 0, to: 0 },
    protectedPartChanges: 0,
    context: { changes: 0, protectedRanges: 0, idsWithoutTextChange: 0 },
  });
});

test("combined changes put every ID in exactly one category", () => {
  const before = {
    source: { same: "Same", gone: "Old", stale: "Save", both: "Open", words: "Close", gap: "Wait" },
    target: { same: "Gleich", gone: "Alt", stale: "Sichern", both: "Öffnen", words: "Zu", extra: "Eins" },
  };
  const after = {
    source: { same: "Same", stale: "Save a copy", both: "Open gate", words: "Close", gap: "Wait here", fresh: "New" },
    target: { same: "Gleich", stale: "Sichern", both: "Tor öffnen", words: "Schließen", fresh: "Neu", extra: "Zwei" },
  };
  const input = structuredClone([before, after]);
  const report = compare(before, after);
  assert.deepEqual([before, after], input, "The comparison must not change its input");
  assert.equal(report.status, "changed");
  assert.deepEqual(Object.fromEntries(report.changes.map(({ id, category }) => [id, category])), {
    both: "english-and-translation",
    extra: "translation-only",
    fresh: "english-added",
    gap: "english-untranslated",
    gone: "english-removed",
    stale: "review-candidate",
    words: "translation-only",
  });
  assert.deepEqual(report.counts.english, { from: 6, to: 6, added: 1, removed: 1, changed: 3 });
  assert.equal(report.counts.reviewCandidates, 1);
  assert.equal(report.counts.englishAndTranslation, 1);
  assert.equal(report.counts.englishUntranslated, 1);
  assert.equal(report.counts.translationOnly, 2);
  assert.deepEqual(find(report, "stale").english, { before: "Save", after: "Save a copy" });
  assert.match(formatText(report), /The translation may still be correct/);
});

test("reports are ordered by ID regardless of the key order in a file", () => {
  const changed = { b: "2", a: "1" };
  const one = compare({ source: {}, target: {} }, { source: changed, target: changed });
  const two = compare({ source: {}, target: {} },
    { source: { a: "1", b: "2" }, target: { a: "1", b: "2" } });
  assert.equal(formatJson(one), formatJson(two));
  assert.deepEqual(one.changes.map(({ id }) => id), ["a", "b"]);
});

test("context-only edits identify the message and leave text counts at zero", () => {
  const report = compare({}, {
    context: { purpose: "A fictional orchard", notes: { "demo.back": "Returns to the orchard" } },
  });
  assert.equal(report.status, "changed");
  assert.deepEqual(report.changes, []);
  assert.deepEqual(report.context, [
    { path: ["notes", "demo.back"], change: "changed", before: "Returns to the garden", after: "Returns to the orchard", id: "demo.back", messageChanged: false },
    { path: ["purpose"], change: "changed", before: "A fictional garden", after: "A fictional orchard", id: null, messageChanged: null },
  ]);
  assert.deepEqual(report.counts.context, { changes: 2, protectedRanges: 0, idsWithoutTextChange: 1 });
  assert.match(formatText(report), /notes > demo\.back \(changed, message text unchanged\)/);
});

test("a context edit alongside a text edit is not called context-only", () => {
  const report = compare({}, {
    source: { ...base.source, "demo.back": "Go back" },
    context: { ...base.context, notes: {} },
  });
  assert.equal(report.context[0].change, "removed");
  assert.equal(report.context[0].messageChanged, true);
  assert.equal(report.counts.context.idsWithoutTextChange, 0);
});

test("UK English reports inherited text and overrides that appear or disappear", () => {
  const before = {
    source: { hue: "Color", tone: "Gray", same: "Save", new: "Center", pin: "Gray cat", all: "Back" },
    target: { hue: "Colour", same: "Save", pin: "Grey cat" },
  };
  const after = {
    source: { hue: "Color", tone: "Dark gray", same: "Save", new: "Center", pin: "Gray fox", all: "Back" },
    target: { new: "Centre", pin: "Grey cat" },
  };
  const report = compare(before, after, "en-GB");
  assert.deepEqual(report.inherits, { from: true, to: true });
  assert.equal(find(report, "tone").category, "english-inherited");
  assert.deepEqual(find(report, "tone").translation, {
    before: { origin: "inherited", text: "Gray" }, after: { origin: "inherited", text: "Dark gray" },
  });
  assert.equal(find(report, "hue").override, "removed");
  assert.equal(find(report, "hue").category, "translation-only");
  assert.deepEqual(find(report, "hue").translation.after, { origin: "inherited", text: "Color" });
  assert.equal(find(report, "same").override, "removed", "Equal wording still means the override was deleted");
  assert.equal(find(report, "new").override, "added");
  assert.equal(find(report, "pin").category, "review-candidate");
  assert.equal(find(report, "all"), undefined);
  assert.equal(report.counts.englishInherited, 1);
  assert.equal(report.counts.overridesAdded, 1);
  assert.equal(report.counts.overridesRemoved, 2);
  assert.deepEqual(report.counts.inheritedIds, { from: 3, to: 4 });
  const text = formatText(report);
  assert.match(text, /en-GB after: {2}"Color" \(inherited\)/);
  assert.match(text, /Override removed, same displayed text/);
});

test("the inherited manifest status also enables fallback", () => {
  const manifest = { locales: { "en-GB": { status: "inherited" } } };
  const report = compare({ manifest, target: {} },
    { manifest, target: {}, source: { ...base.source, "demo.back": "Return" } }, "en-GB");
  assert.equal(find(report, "demo.back").category, "english-inherited");
  // Other locales never fall back, so an absent entry stays absent.
  assert.equal(compare({ target: {} }, { target: {} }).counts.inheritedIds.to, 0);
});

test("turning inheritance off is a change even if all text is explicit", () => {
  const off = { locales: { "en-GB": { status: "draft" } } };
  const report = compare({}, { manifest: off }, "en-GB");
  assert.equal(report.status, "changed");
  assert.deepEqual(report.inherits, { from: true, to: false });
  assert.match(formatText(report), /Inherits en-US: true -> false/);
});

test("protected parts show repeated placeholders, product terms and Safe{Wallet}", () => {
  const report = compare({
    source: { pay: "Send {count} to Safe{Wallet}", post: "A Wave" },
    target: { pay: "{count} an Safe{Wallet} senden", post: "Eine Wave" },
  }, {
    source: { pay: "Send {count} of {count} NFTs", post: "A Drop" },
    target: { pay: "{count} an Safe{Wallet} senden", post: "Ein Drop" },
  });
  assert.deepEqual(find(report, "pay").protectedParts, {
    current: ["NFT", "{count}", "{count}"],
    english: { added: ["NFT", "{count}"], removed: ["Safe{Wallet}"] },
    translation: { added: [], removed: [] },
  });
  assert.deepEqual(find(report, "post").protectedParts.translation, { added: ["Drop"], removed: ["Wave"] });
  assert.equal(report.counts.protectedPartChanges, 2);
  assert.match(formatText(report), /Protected parts removed in en-US: Safe\{Wallet\}/);
});

test("a new digest for a fixed slot is visible when the English text is unchanged", () => {
  const text = { help: "Open {fixed0}Help{fixed1}" };
  const binding = (digit) => ({ help: { sha256: digit.repeat(64), ranges: [[5, 6], [10, 12]] } });
  const state = { source: text, target: text };
  const report = compare({ ...state, context: { protectedParts: binding("1") } },
    { ...state, context: { protectedParts: binding("2") } });
  assert.deepEqual(report.changes, []);
  assert.equal(report.counts.context.protectedRanges, 1);
  assert.deepEqual(report.context[0].path, ["protectedParts", "help"]);
  assert.equal(report.context[0].messageChanged, false);
  const added = compare({ ...state, context: {} }, { ...state, context: { protectedParts: binding("1") } });
  assert.equal(added.context[0].id, "help");
});

test("a missing locale still compares English and marks translation counts unknown", () => {
  const report = compare({ target: null }, { source: { ...base.source, "demo.back": "Return" } });
  assert.equal(report.status, "incomplete");
  assert.deepEqual(report.missing, [{ side: "from", file: "catalogs/header-search/de-DE.json" }]);
  assert.equal(report.counts.english.changed, 1);
  assert.equal(find(report, "demo.back").category, "english-changed");
  for (const name of ["reviewCandidates", "translationOnly", "overridesRemoved", "protectedPartChanges"]) {
    assert.equal(report.counts[name], null, name);
  }
  assert.match(formatText(report), /Review candidates: not compared/);
});

test("a missing catalog is incomplete even when both revisions lack it", () => {
  const none = { source: null, target: null, context: null, manifest: null };
  for (const [before, after, files] of [[none, {}, 4], [none, none, 8]]) {
    const report = compare(before, after);
    assert.equal(report.status, "incomplete");
    assert.equal(report.missing.length, files);
    assert.equal(report.changes, null);
    assert.equal(report.context, null);
    assert.equal(report.counts.english, null);
    assert.match(formatText(report), /English IDs: not compared/);
  }
});

test("invalid input is rejected and unsafe characters stay visible", () => {
  for (const locale of ["../de-DE", "de-de", "", "en-US", "context", "manifest"]) {
    assert.throws(() => compare({}, {}, locale), locale);
  }
  assert.throws(() => compare({}, { target: { "demo.back": 5 } }), /Expected text for demo\.back/);
  assert.throws(() => readSnapshot("../header-search", "de-DE", "HEAD"), /Unknown catalog/);
  assert.throws(() => readSnapshot("header-search", "de-DE", "--all"), /Invalid revision/);
  const report = compare({}, { target: { ...base.target, "demo.back": "\u001b[31m\u202eZurück" } });
  for (const output of [formatText(report), formatJson(report)]) {
    assert.doesNotMatch(output, /[\u001b\u202e]/u);
    assert.match(output, /\\u001b\[31m\\u202e/);
  }
  assert.deepEqual(JSON.parse(formatJson(report)), report);
});

test("the command compares two real Git revisions without changing the checkout", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "catalog-diff-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  // Hooks set GIT_DIR and similar values. Never let them redirect this fixture.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(repo, "no-config") });
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=Example",
    "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", ...args], { env, encoding: "utf8" }).trim();
  const directory = join(repo, "catalogs", "header-search");
  const write = (file, data) => writeFileSync(join(directory, file), JSON.stringify(data, null, 2) + "\n");
  const commit = (message) => {
    git("add", ".");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  mkdirSync(directory, { recursive: true });
  mkdirSync(join(repo, "tools"));
  for (const file of ["catalog.mjs", "diff.mjs"]) {
    copyFileSync(fileURLToPath(new URL("../tools/" + file, import.meta.url)), join(repo, "tools", file));
  }
  write("en-US.json", base.source);
  write("context.json", base.context);
  write("manifest.json", base.manifest);
  const first = commit("English only");
  write("de-DE.json", base.target);
  const second = commit("Add German");
  write("en-US.json", { ...base.source, "demo.back": "Back to the garden" });
  const third = commit("Clarify the button");
  // Uncommitted work must not enter the report.
  write("de-DE.json", { "demo.back": "Uncommitted" });
  const state = () => [git("status", "--porcelain"), git("rev-parse", "HEAD"), readFileSync(join(directory, "de-DE.json"), "utf8")];
  const before = state();

  const run = (...args) => spawnSync(process.execPath, [join(repo, "tools", "diff.mjs"), ...args], { env, encoding: "utf8" });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const output = ok("header-search", "de-DE", second, third, "--json");
  assert.equal(output, ok("header-search", "de-DE", "HEAD~1", "HEAD", "--json"), "Branch names must not affect output");
  const report = JSON.parse(output);
  assert.equal(report.from.commit, second);
  assert.equal(report.to.commit, third);
  assert.equal(report.counts.reviewCandidates, 1);
  assert.equal(report.changes[0].translation.after.text, "Zurück");
  const text = ok("header-search", "de-DE", second, third);
  assert.ok(text.includes(second) && text.includes(third));
  assert.match(text, /Review candidates: 1\n/);

  const added = JSON.parse(ok("header-search", "de-DE", first, second, "--json"));
  assert.equal(added.status, "incomplete");
  assert.deepEqual(added.missing, [{ side: "from", file: "catalogs/header-search/de-DE.json" }]);
  assert.equal(JSON.parse(ok("header-search", "de-DE", third, third, "--json")).status, "unchanged");
  assert.equal(JSON.parse(ok("page-share", "de-DE", second, third, "--json")).missing.length, 8);

  const unknown = run("header-search", "de-DE", "no-such-revision", "HEAD");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Cannot find commit "no-such-revision"/);
  assert.equal(unknown.stdout, "");
  assert.match(run("header-search", "de-DE", first).stderr, /^Usage:/);
  assert.deepEqual(state(), before);
});

test("en-GB overrides added or removed with English IDs and context-only unchanged text", () => {
  const withNewAndRemoved = compare(
    {
      source: { "demo.keep": "Color", "demo.gone": "Center" },
      target: { "demo.keep": "Color", "demo.gone": "Centre" },
      context: { notes: { "demo.keep": "Old note" } },
    },
    {
      source: { "demo.keep": "Color", "demo.added": "Favorite" },
      target: { "demo.added": "Favourite" },
      context: { notes: { "demo.keep": "New note" } },
    },
    "en-GB",
  );
  assert.equal(withNewAndRemoved.counts.overridesAdded, 1);
  assert.equal(withNewAndRemoved.counts.overridesRemoved, 2);
  assert.equal(withNewAndRemoved.changes.find((entry) => entry.id === "demo.added")?.override, "added");
  assert.equal(withNewAndRemoved.changes.find((entry) => entry.id === "demo.gone")?.override, "removed");
  assert.equal(withNewAndRemoved.changes.find((entry) => entry.id === "demo.keep")?.override, "removed");
  assert.equal(withNewAndRemoved.context.find((entry) => entry.id === "demo.keep")?.messageChanged, false);
});

const inheritedUk = { source: "en-US", locales: { "en-GB": { status: "inherited" } } };
const compareUk = (catalog, before, after) => compareSnapshots({
  catalog,
  locale: "en-GB",
  from: { ...base, context: {}, ...before },
  to: { ...base, context: {}, commit: "b".repeat(40), ...after },
});

test("inherited artwork and page sharing files are copies, not UK overrides", () => {
  for (const catalog of ["artwork-share", "page-share"]) {
    const source = JSON.parse(readFileSync(new URL("../catalogs/" + catalog + "/en-US.json", import.meta.url), "utf8"));
    const total = Object.keys(source).length;
    const copy = (text) => ({ source: text, target: { ...text }, manifest: inheritedUk });
    const same = compareUk(catalog, copy(source), copy(source));
    assert.equal(same.status, "unchanged", catalog);
    assert.deepEqual(same.counts.inheritedIds, { from: total, to: total }, catalog);

    const [edited, removed] = Object.keys(source);
    const next = { ...source, [edited]: source[edited] + " again", fresh: "New", extra: "More" };
    delete next[removed];
    const report = compareUk(catalog, copy(source), copy(next));
    assert.deepEqual(report.counts.inheritedIds, { from: total, to: total + 1 }, catalog);
    assert.equal(find(report, edited).category, "english-inherited");
    assert.equal(find(report, "fresh").category, "english-added");
    assert.deepEqual(find(report, "fresh").translation.after, { origin: "inherited", text: "New" });
    assert.equal(find(report, removed).category, "english-removed");
    assert.ok(report.changes.every(({ override }) => override === null), catalog);
    assert.equal(report.counts.englishInherited, 1);
    assert.equal(report.counts.englishAndTranslation, 0);
    assert.equal(report.counts.overridesAdded, 0);
    assert.equal(report.counts.overridesRemoved, 0);
    assert.match(formatText(report), /Inherited text changed with English: 1\n/);
  }
});

test("sparse UK files keep entries that match US English explicit", () => {
  const source = { same: "Save", hue: "Color", plain: "Back" };
  for (const [catalog, manifest] of [["header-search", inheritedUk], ["sitewide", base.manifest]]) {
    const report = compareUk(catalog,
      { source, target: { same: "Save", hue: "Colour" }, manifest },
      { source: { ...source, same: "Save now" }, target: { same: "Save now", hue: "Colour", plain: "Back" }, manifest });
    assert.deepEqual(report.counts.inheritedIds, { from: 1, to: 0 }, catalog);
    assert.equal(find(report, "same").category, "english-and-translation");
    assert.deepEqual(find(report, "same").translation, {
      before: { origin: "file", text: "Save" }, after: { origin: "file", text: "Save now" },
    });
    assert.equal(find(report, "plain").override, "added");
    assert.equal(report.counts.overridesAdded, 1);
  }
});

test("each revision's UK status decides whether its full file is a copy", () => {
  const source = { copy: "Copy", hue: "Color", tone: "Gray" };
  const copied = { source, target: source, manifest: inheritedUk };
  for (const catalog of ["artwork-share", "page-share"]) {
    for (const status of ["draft", "ai-reviewed", "reviewed"]) {
      const manifest = { source: "en-US", locales: { "en-GB": { status } } };
      const edited = { source, target: { ...source, hue: "Colour" }, manifest };
      const started = compareUk(catalog, copied, edited);
      assert.deepEqual(started.inherits, { from: true, to: false });
      assert.deepEqual(started.counts.inheritedIds, { from: 3, to: 0 });
      assert.deepEqual(started.changes.map(({ id, category }) => [id, category]), [["hue", "translation-only"]]);
      assert.deepEqual(started.changes[0].translation, {
        before: { origin: "inherited", text: "Color" }, after: { origin: "file", text: "Colour" },
      });

      const stopped = compareUk(catalog, edited, copied);
      assert.deepEqual(stopped.counts.inheritedIds, { from: 0, to: 3 });
      assert.deepEqual(stopped.changes.map(({ id, category }) => [id, category]), [["hue", "translation-only"]]);
      assert.deepEqual(stopped.changes[0].translation.after, { origin: "inherited", text: "Color" });

      const statusOnly = compareUk(catalog, copied, { ...copied, manifest });
      assert.equal(statusOnly.status, "changed");
      assert.deepEqual(statusOnly.changes, []);
      assert.deepEqual(statusOnly.counts.inheritedIds, { from: 3, to: 0 });
    }
  }
});

test("an inherited copy that no longer matches US English stays visible", () => {
  const source = { copy: "Copy", tone: "Gray" };
  const report = compareUk("artwork-share",
    { source, target: source, manifest: inheritedUk },
    { source: { ...source, copy: "Copy image" }, target: source, manifest: inheritedUk });
  assert.equal(find(report, "copy").category, "review-candidate");
  assert.deepEqual(find(report, "copy").translation.after, { origin: "file", text: "Copy" });
  assert.deepEqual(report.counts.inheritedIds, { from: 2, to: 1 });
});
