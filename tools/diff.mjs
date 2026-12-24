// Show what changed in one catalog and locale between two local Git revisions.
// This reads committed files only. It never writes catalogs, hashes or statuses.
//
//   node tools/diff.mjs CATALOG LOCALE FROM TO [--json]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { catalogRoot, productNames, tokens } from "./catalog.mjs";

const usage = "Usage: node tools/diff.mjs CATALOG LOCALE FROM TO [--json]";
const root = fileURLToPath(new URL("../", import.meta.url));

// Each changed ID belongs to exactly one category.
const categories = {
  "review-candidate": "Review candidates: English changed, displayed translation did not",
  "english-and-translation": "English and translation both changed",
  "english-inherited": "English changed and the locale inherits the new text",
  "english-untranslated": "English changed, no translation in either revision",
  "english-changed": "English changed, translation not compared",
  "english-added": "New English IDs",
  "english-removed": "Removed English IDs",
  "translation-only": "Translation-only changes",
};

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
const union = (...objects) => [...new Set(objects.flatMap((object) => Object.keys(object)))].sort();

function checkLocale(locale) {
  let canonical;
  try {
    [canonical] = Intl.getCanonicalLocales(locale);
  } catch {
    // Report malformed tags in the same way as noncanonical ones.
  }
  assert.ok(canonical && canonical === locale, "Use a canonical locale tag such as de-DE");
  assert.ok(locale !== "context" && locale !== "manifest", "Choose a locale tag, not a catalog metadata filename");
  assert.notEqual(locale, "en-US", "Choose a translated locale. Every report already compares en-US");
}

function protectedParts(text) {
  if (text === null) return [];
  const names = text.match(productNames) ?? [];
  const wallets = text.match(/Safe\{Wallet\}/gu) ?? [];
  return [...tokens(text), ...names, ...wallets].sort();
}

// Compare occurrences, so losing one of two identical placeholders is visible.
function partChanges(before, after) {
  const removed = protectedParts(before);
  const added = [];
  for (const part of protectedParts(after)) {
    const index = removed.indexOf(part);
    if (index === -1) added.push(part);
    else removed.splice(index, 1);
  }
  return { added, removed };
}

function contextChanges(before, after, path = []) {
  if (isDeepStrictEqual(before, after)) return [];
  // Keep each protected range and digest together. Split new or removed
  // top-level sections into entries so an affected message can be identified.
  const leaf = path[0] === "protectedParts" && path.length === 2;
  const sides = [before, after].filter((value) => value !== undefined);
  const section = path.length === 1 && sides.length === 1 &&
    isObject(sides[0]) && Object.keys(sides[0]).length > 0;
  if (!leaf && sides.every(isObject) && (sides.length === 2 || section)) {
    const [left, right] = [before ?? {}, after ?? {}];
    return union(left, right).flatMap((key) =>
      contextChanges(own(left, key), own(right, key), [...path, key]));
  }
  const change = before === undefined ? "added" : after === undefined ? "removed" : "changed";
  return [{
    path,
    change,
    ...(before !== undefined && { before }),
    ...(after !== undefined && { after }),
  }];
}

function inheritsSource(manifest, locale) {
  const entry = own(manifest.locales ?? {}, locale) ?? {};
  return entry.status === "inherited" || entry.inherits === "en-US";
}

// An inherited search file holds only overrides. The other inherited files are
// full copies of US English, so their matching entries are not UK wording.
function copiesSource(manifest, locale, catalog) {
  return own(manifest.locales ?? {}, locale)?.status === "inherited" && catalog !== "header-search";
}

// "file" is explicit text, even if it matches English in a sparse file.
// "inherited" is US text, from fallback or a full copy. "absent" means the
// reader has neither. Text that differs from US English in a full copy fails
// validation, so keep it visible as "file" instead of hiding the mismatch.
function displayed(source, target, inherits, copies, id) {
  const copied = copies && Object.hasOwn(source, id) && own(target, id) === source[id];
  if (Object.hasOwn(target, id) && !copied) return { origin: "file", text: target[id] };
  if (inherits && Object.hasOwn(source, id)) return { origin: "inherited", text: source[id] };
  return { origin: "absent", text: null };
}

function categorize(english, translation) {
  if (english.before === english.after) return "translation-only";
  if (english.before === null) return "english-added";
  if (english.after === null) return "english-removed";
  if (!translation) return "english-changed";
  const { before, after } = translation;
  if (before.origin === "inherited" && after.origin === "inherited") return "english-inherited";
  if (before.origin === "absent" && after.origin === "absent") return "english-untranslated";
  return before.text === after.text ? "review-candidate" : "english-and-translation";
}

// A snapshot is { commit, source, target, context, manifest }. The last four
// hold parsed JSON, or null if that file does not exist in the revision.
export function compareSnapshots({ catalog, locale, from, to }) {
  checkLocale(locale);
  const files = {
    source: "en-US.json",
    target: locale + ".json",
    context: "context.json",
    manifest: "manifest.json",
  };
  const missing = [];
  for (const [side, snapshot] of Object.entries({ from, to })) {
    for (const [part, file] of Object.entries(files)) {
      const data = snapshot[part];
      const where = `${side} ${catalog}/${file}`;
      if (data === null) {
        missing.push({ side, file: `catalogs/${catalog}/${file}` });
        continue;
      }
      assert.ok(isObject(data), "Expected a JSON object in " + where);
      if (part === "source" || part === "target") {
        for (const [id, text] of Object.entries(data)) {
          assert.equal(typeof text, "string", `Expected text for ${id} in ${where}`);
        }
      }
    }
  }
  const both = (part) => from[part] !== null && to[part] !== null;
  const compareEnglish = both("source");
  const compareTranslation = compareEnglish && both("target") && both("manifest");
  const inherits = {
    from: from.manifest && inheritsSource(from.manifest, locale),
    to: to.manifest && inheritsSource(to.manifest, locale),
  };
  const copies = {
    from: from.manifest && copiesSource(from.manifest, locale, catalog),
    to: to.manifest && copiesSource(to.manifest, locale, catalog),
  };

  const changes = compareEnglish ? [] : null;
  const inheritedIds = { from: 0, to: 0 };
  if (compareEnglish) {
    const ids = compareTranslation
      ? union(from.source, to.source, from.target, to.target)
      : union(from.source, to.source);
    for (const id of ids) {
      const english = { before: own(from.source, id) ?? null, after: own(to.source, id) ?? null };
      let translation = null;
      if (compareTranslation) {
        translation = {
          before: displayed(from.source, from.target, inherits.from, copies.from, id),
          after: displayed(to.source, to.target, inherits.to, copies.to, id),
        };
        if (translation.before.origin === "inherited") inheritedIds.from++;
        if (translation.after.origin === "inherited") inheritedIds.to++;
      }
      // A status change alone can turn a copied entry into an explicit one.
      // The report shows it under inherits, not as a change to every message.
      const sameEntry = translation && own(from.target, id) === own(to.target, id) &&
        translation.before.text === translation.after.text;
      if (english.before === english.after && (!translation || sameEntry)) continue;
      const override = !translation ? null
        : inherits.to && translation.after.origin === "file" && translation.before.origin !== "file" ? "added"
        : inherits.from && translation.before.origin === "file" && translation.after.origin !== "file" ? "removed"
        : null;
      changes.push({
        id,
        category: categorize(english, translation),
        english,
        translation,
        // An override can appear or disappear with an English ID, or disappear without changing displayed words.
        override,
        protectedParts: {
          current: protectedParts(english.after),
          english: partChanges(english.before, english.after),
          translation: translation && partChanges(translation.before.text, translation.after.text),
        },
      });
    }
  }

  let context = null;
  if (both("context")) {
    const textChanged = new Set(
      (changes ?? [])
        .filter(({ english, translation }) =>
          english.before !== english.after ||
          (translation && translation.before.text !== translation.after.text))
        .map(({ id }) => id),
    );
    context = contextChanges(from.context, to.context).map((entry) => {
      const id = compareEnglish && entry.path.length > 1 &&
        (Object.hasOwn(from.source, entry.path[1]) || Object.hasOwn(to.source, entry.path[1]))
        ? entry.path[1] : null;
      return {
        ...entry,
        id,
        // Null means shared guidance, or files that could not be compared.
        messageChanged: id === null || !compareTranslation ? null : textChanged.has(id),
      };
    });
  }

  const count = (list, test) => list.filter(test).length;
  const translated = (test) => (compareTranslation ? count(changes, test) : null);
  const inCategory = (name) => translated(({ category }) => category === name);
  const counts = {
    english: compareEnglish ? {
      from: Object.keys(from.source).length,
      to: Object.keys(to.source).length,
      added: count(changes, ({ category }) => category === "english-added"),
      removed: count(changes, ({ category }) => category === "english-removed"),
      changed: count(changes, ({ english: { before, after } }) =>
        before !== null && after !== null && before !== after),
    } : null,
    reviewCandidates: inCategory("review-candidate"),
    englishAndTranslation: inCategory("english-and-translation"),
    englishInherited: inCategory("english-inherited"),
    englishUntranslated: inCategory("english-untranslated"),
    translationOnly: inCategory("translation-only"),
    overridesAdded: translated(({ override }) => override === "added"),
    overridesRemoved: translated(({ override }) => override === "removed"),
    inheritedIds: compareTranslation ? inheritedIds : null,
    protectedPartChanges: compareTranslation ? count(changes, ({ protectedParts: parts }) =>
      [parts.english, parts.translation].some(({ added, removed }) => added.length + removed.length > 0)) : null,
    context: context && {
      changes: context.length,
      protectedRanges: count(context, ({ path }) => path[0] === "protectedParts"),
      idsWithoutTextChange: compareTranslation
        ? new Set(context.filter(({ messageChanged }) => messageChanged === false).map(({ id }) => id)).size
        : null,
    },
  };
  const changed = changes?.length || context?.length || inherits.from !== inherits.to;
  return {
    catalog,
    locale,
    from: { commit: from.commit },
    to: { commit: to.commit },
    // Missing files can hide changes, so never call that result unchanged.
    status: missing.length ? "incomplete" : changed ? "changed" : "unchanged",
    missing,
    inherits,
    counts,
    changes,
    context,
  };
}

function git(repo, args) {
  // Stay offline even in a partial clone, and read the recorded objects.
  return execFileSync("git", ["-c", "protocol.allow=never", "-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function readSnapshot(catalog, locale, name, repo = root) {
  catalogRoot(catalog); // Reject unknown catalogs and paths.
  checkLocale(locale);
  assert.ok(name && !name.startsWith("-"), "Invalid revision " + JSON.stringify(name));
  let commit;
  try {
    commit = git(repo, ["rev-parse", "--verify", "--quiet", name + "^{commit}"]).trim();
  } catch (cause) {
    if (cause.code) throw cause; // Git itself could not start.
    throw new Error(`Cannot find commit ${JSON.stringify(name)} in this checkout. ` +
      "Check the name, or fetch the missing history first.", { cause });
  }
  const read = (file) => {
    const path = `catalogs/${catalog}/${file}`;
    const entry = git(repo, ["ls-tree", "-z", commit, "--", path]);
    if (!entry) return null;
    const [, mode, object] = entry.match(/^(\d+) \w+ ([0-9a-f]+)\t/u);
    assert.ok(mode.startsWith("100"), `${commit}:${path} is not a regular file`);
    const text = git(repo, ["cat-file", "blob", object]);
    try {
      return JSON.parse(text);
    } catch (cause) {
      throw new Error(`Invalid JSON in ${commit}:${path}`, { cause });
    }
  };
  return {
    commit,
    source: read("en-US.json"),
    target: read(locale + ".json"),
    context: read("context.json"),
    manifest: read("manifest.json"),
  };
}

// Older revisions may predate validation. Make terminal controls and invisible
// direction marks visible. These escapes are also valid inside JSON strings.
function visible(text) {
  return text.replace(/[\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/gu,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function formatJson(report) {
  return visible(JSON.stringify(report, null, 2));
}

export function formatText(report) {
  const { catalog, locale, from, to, status, missing, inherits, counts, changes, context } = report;
  const quote = (value) => (value === undefined || value === null ? "(none)" : JSON.stringify(value));
  const number = (value) => value ?? "not compared";
  const lines = [
    `Catalog changes: ${catalog}, ${locale}`,
    `From ${from.commit}`,
    `To   ${to.commit}`,
    `Result: ${status}`,
  ];
  for (const { side, file } of missing) lines.push(`Missing in ${side}: ${file}`);
  if (missing.length) lines.push("Comparisons that need a missing file say \"not compared\". That does not mean zero.");
  const { english } = counts;
  lines.push(
    "",
    "English IDs: " + (english
      ? `${english.from} -> ${english.to} (${english.added} new, ${english.removed} removed, ${english.changed} changed)`
      : "not compared"),
    `Review candidates: ${number(counts.reviewCandidates)}`,
    `English and translation changed: ${number(counts.englishAndTranslation)}`,
    `English changed, untranslated: ${number(counts.englishUntranslated)}`,
    `Translation-only: ${number(counts.translationOnly)}`,
    `IDs with protected part changes: ${number(counts.protectedPartChanges)}`,
    "Context entries changed: " + (counts.context
      ? `${counts.context.changes} (${counts.context.protectedRanges} protected ranges; ` +
        `IDs without a text change: ${number(counts.context.idsWithoutTextChange)})`
      : "not compared"),
  );
  if (inherits.from || inherits.to) {
    const ids = counts.inheritedIds;
    lines.push(
      `Inherits en-US: ${inherits.from ?? "unknown"} -> ${inherits.to ?? "unknown"}`,
      "Inherited IDs: " + (ids ? `${ids.from} -> ${ids.to}` : "not compared"),
      `Inherited text changed with English: ${number(counts.englishInherited)}`,
      `Overrides added: ${number(counts.overridesAdded)}, removed: ${number(counts.overridesRemoved)}`,
    );
  }

  for (const [category, title] of Object.entries(categories)) {
    const entries = changes?.filter((change) => change.category === category) ?? [];
    if (!entries.length) continue;
    lines.push("", `${title} (${entries.length})`);
    if (category === "review-candidate") lines.push("The translation may still be correct. Check the meaning.");
    for (const { id, english: text, translation, override, protectedParts: parts } of entries) {
      lines.push("", "  " + id);
      if (text.before === text.after) lines.push(`    en-US: ${quote(text.after)}`);
      else lines.push(`    en-US before: ${quote(text.before)}`, `    en-US after:  ${quote(text.after)}`);
      if (translation) {
        const label = ({ origin, text: value }) =>
          quote(value) + (origin === "inherited" ? " (inherited)" : "");
        const { before, after } = translation;
        if (isDeepStrictEqual(before, after)) lines.push(`    ${locale}: ${label(after)}`);
        else lines.push(`    ${locale} before: ${label(before)}`, `    ${locale} after:  ${label(after)}`);
      }
      if (override) lines.push(`    Override ${override}${translation.before.text === translation.after.text ? ", same displayed text" : ""}`);
      if (parts.current.length) lines.push(`    Protected in current English: ${parts.current.join(", ")}`);
      for (const [name, delta] of [["en-US", parts.english], [locale, parts.translation]]) {
        if (!delta) continue;
        if (delta.added.length) lines.push(`    Protected parts added in ${name}: ${delta.added.join(", ")}`);
        if (delta.removed.length) lines.push(`    Protected parts removed in ${name}: ${delta.removed.join(", ")}`);
      }
    }
  }
  if (context?.length) {
    lines.push("", `Context changes (${context.length})`);
    for (const { path, change, before, after, messageChanged } of context) {
      const note = messageChanged === false ? ", message text unchanged" : "";
      lines.push("", `  ${path.join(" > ")} (${change}${note})`);
      if (change !== "added") lines.push(`    before: ${quote(before)}`);
      if (change !== "removed") lines.push(`    after:  ${quote(after)}`);
    }
  }
  return lines.map((line) => visible(line).replace(/[\u0000-\u001f]/gu,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"))).join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const json = args.includes("--json");
    const names = args.filter((arg) => arg !== "--json");
    assert.ok(names.length === 4 && !names.some((name) => name.startsWith("-")), usage);
    const [catalog, locale, from, to] = names;
    const report = compareSnapshots({
      catalog,
      locale,
      from: readSnapshot(catalog, locale, from),
      to: readSnapshot(catalog, locale, to),
    });
    console.log(json ? formatJson(report) : formatText(report));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
