import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lint, noisyRules, rules } from "../tools/lint.mjs";

// The languages here are invented. Each locale swaps the letters of the
// English words, so every word has one translation the checks can learn.
const latin = "abcdefghijklmnopqrstuvwxyz";
const cyrillic = "абвгдежзиклмнопрстуфхцчшщы";
const han = "天地人山水火木金土日月星云石竹米羊耳舟色虫血行衣西言";
const locales = ["cs-CZ", "da-DK", "de-DE", "es-ES", "et-EE", "fi-FI", "fr-FR", "hr-HR", "hu-HU", "it-IT", "nl-NL", "pl-PL", "pt-BR", "ro-RO", "ru-RU", "sk-SK", "sv-SE", "zh-Hant"];
const swap = (locale, text) => {
  const alphabet = { "ru-RU": cyrillic, "zh-Hant": han }[locale] ?? latin;
  const local = text.replace(/\{[^}]*\}|[A-Za-z]/gu, (letter) => {
    if (letter.length > 1) return letter;
    const next = alphabet[(latin.indexOf(letter.toLowerCase()) * 5 + locales.indexOf(locale) + 3) % 26];
    return letter === letter.toLowerCase() ? next : next.toUpperCase();
  });
  return locale === "zh-Hant" ? local.replaceAll(" ", "") : local;
};

const source = {
  "shed.save": "Save basket",
  "shed.full": "The basket is almost full. Press Save basket to keep these flowers.",
  "shed.pick": "Pick a kettle (or a ladder) from the shed",
  "shed.size": "Use a photograph smaller than 10 MB for this ladder",
  "shed.tins": "There are biscuits in that old tin",
  "shed.sign": 'The sign on the door says "wooden ladder" today',
};
for (const verb of ["Water", "Paint", "Carry", "Count", "Borrow", "Repair"]) {
  for (const noun of ["kettle", "ladder", "window", "blanket", "lantern", "basket"]) {
    for (const look of ["yellow", "wooden", "broken", "narrow"]) {
      source["garden." + verb.toLowerCase() + "." + noun + "." + look] =
        verb + " the " + look + " " + noun + " before breakfast. Then call the gardener.";
    }
  }
}

function fixture(changes = {}) {
  const translations = Object.fromEntries(locales.map((locale) =>
    [locale, Object.fromEntries(Object.entries(source).map(([id, en]) => [id, swap(locale, en)]))]));
  for (const [locale, entries] of Object.entries(changes)) Object.assign(translations[locale], entries);
  return [{ name: "garden", source, locales: translations }];
}

const find = (changes, options) => lint(fixture(changes), options).map(({ rule, locale, id }) => [rule, locale, id]);
const everywhere = (id, change) => Object.fromEntries(locales.map((locale) => [locale, { [id]: change(locale) }]));
const kettle = "garden.water.kettle.yellow";
const lantern = "garden.repair.lantern.broken";

test("a consistent catalog has no hits", () => {
  assert.deepEqual(find({}, { all: true }), []);
});

test("finds the text of another message", () => {
  const hits = find({ "it-IT": { [kettle]: swap("it-IT", "Repair the broken lantern after dinner. Never wake the neighbour.") } });
  assert.deepEqual(hits, [["missing-words", "it-IT", kettle]]);
});

test("shows weaker evidence on request, also without spaces between words", () => {
  const changes = { "zh-Hant": { [kettle]: swap("zh-Hant", source[lantern]) } };
  assert.deepEqual(find(changes), []);
  assert.deepEqual(find(changes, { rules: ["odd-wording"] }), [["odd-wording", "zh-Hant", kettle]]);
});

test("finds a lost sentence", () => {
  assert.deepEqual(find({ "fr-FR": { [kettle]: swap("fr-FR", "Water the yellow kettle.") } }), [["too-short", "fr-FR", kettle]]);
});

test("missing translations do not teach English wording to a locale", () => {
  const [garden] = fixture({ "it-IT": { [kettle]: swap("it-IT", "Repair the broken lantern after dinner. Never wake the neighbour.") } });
  const only = { rules: ["missing-words"] };
  const expected = lint([garden], only);
  assert.equal(expected.length, 1);
  const earlier = { name: "earlier", source, locales: { "it-IT": {} } };
  assert.deepEqual(lint([earlier, garden], only), expected);
});

test("missing translations do not change the locale or message length medians", () => {
  const list = { a: "A".repeat(80), b: "B".repeat(80), c: "C".repeat(80) };
  const short = { a: "a".repeat(10), b: "b".repeat(40), c: "c".repeat(40) };
  const garden = { name: "garden", source: list, locales: { "es-ES": short, "de-DE": { ...list } } };
  const only = { rules: ["too-short"] };
  const expected = lint([garden], only);
  assert.equal(expected.length, 1);
  const attic = { name: "attic", source: list, locales: { "de-DE": list } };
  assert.deepEqual(lint([garden, attic], only), expected);
  // Only one locale supplies this message. The fallback cannot be its peer.
  delete garden.locales["de-DE"].a;
  assert.deepEqual(lint([garden, attic], only), []);
});

test("accepts a message that is short in every language", () => {
  assert.deepEqual(find(everywhere(kettle, (locale) => swap(locale, "Water the yellow kettle."))), []);
});

test("finds a message with text added", () => {
  const text = swap("fr-FR", source[kettle] + " " + source[lantern]);
  assert.deepEqual(find({ "fr-FR": { [kettle]: text } }, { rules: ["too-long"] }), [["too-long", "fr-FR", kettle]]);
});

test("finds two messages on one screen with the same translation", () => {
  const [hit, ...rest] = lint(fixture({ "de-DE": { [kettle]: swap("de-DE", source["garden.water.kettle.wooden"]) } }));
  assert.deepEqual([hit.rule, hit.locale, hit.id, rest.length], ["same-text", "de-DE", kettle, 0]);
  assert.match(hit.why, /same as garden\.water\.kettle\.wooden/u);
});

test("keeps a merge that several languages share out of the default rules", () => {
  const changes = Object.fromEntries(["de-DE", "nl-NL", "sv-SE"].map((locale) =>
    [locale, { [kettle]: swap(locale, source["garden.water.kettle.wooden"]) }]));
  assert.deepEqual(find(changes), []);
  assert.deepEqual(find(changes, { rules: ["shared-text"] }).map(([, locale]) => locale), ["de-DE", "nl-NL", "sv-SE"]);
});

test("finds a text that replaced many messages", () => {
  const ids = Object.keys(source).filter((id) => id.startsWith("garden."));
  const hits = lint(fixture({ "de-DE": Object.fromEntries(ids.map((id) => [id, "Xyz"])) }), { rules: ["same-text"] });
  assert.ok(hits.some(({ id }) => id === kettle));
  assert.deepEqual(hits.filter(({ score }) => !Number.isFinite(score)), []);
});

test("finds a label with the usual text of another label", () => {
  const shed = { "shed.basket": "Baskets", "attic.lantern": "Lanterns" };
  const catalogs = fixture();
  catalogs.push({ name: "labels", source: shed, locales: Object.fromEntries(locales.map((locale) =>
    [locale, Object.fromEntries(Object.entries(shed).map(([id, en]) => [id, swap(locale, en)]))])) });
  catalogs[1].locales["es-ES"]["shed.basket"] = swap("es-ES", "Lanterns");
  assert.deepEqual(lint(catalogs, { rules: ["wrong-label"] }).map(({ rule, locale, id }) => [rule, locale, id]),
    [["wrong-label", "es-ES", "shed.basket"]]);
});

test("finds a sentence or a label left in English", () => {
  for (const id of [lantern, "shed.tins", "shed.save"]) {
    assert.deepEqual(find({ "pl-PL": { [id]: source[id] } }, { rules: ["untranslated"] }), [["untranslated", "pl-PL", id]]);
  }
});

test("accepts English that most locales keep", () => {
  assert.deepEqual(find(everywhere("shed.save", () => source["shed.save"]), { rules: ["untranslated"] }), []);
});

test("finds English left inside a translation", () => {
  const text = swap("pl-PL", "Repair the broken lantern before breakfast.") + " Then call the gardener.";
  assert.deepEqual(find({ "pl-PL": { [lantern]: text } }, { rules: ["english-words"] }), [["english-words", "pl-PL", lantern]]);
});

test("finds three English words next to two longer ones", () => {
  const text = swap("pl-PL", "Water the yellow kettle") + " before breakfast. " + swap("pl-PL", "Now") + " Then call the " + swap("pl-PL", "gardener.");
  const [hit] = lint(fixture({ "pl-PL": { [kettle]: text } }), { rules: ["english-words"] });
  assert.equal(hit?.why, "left in English: then call the");
});

test("counts the first translated occurrence of each English source per locale", () => {
  const labels = Object.fromEntries(Array.from({ length: 8 }, (_, i) => ["lamp." + i, "Repair broken lantern " + i]));
  const garden = { name: "garden", source: labels, locales: Object.fromEntries(locales.map((locale) =>
    [locale, Object.fromEntries(Object.entries(labels).map(([id, en]) => [id, swap(locale, en)]))])) };
  garden.locales["pl-PL"]["lamp.0"] = "Tekst: Repair broken lantern 0";
  const attic = { name: "attic", source: { "attic.lamp": labels["lamp.0"] }, locales: { "de-DE": {} } };
  const hits = lint([attic, garden], { rules: ["english-words"] });
  assert.deepEqual(hits.map(({ locale, id }) => [locale, id]), [["pl-PL", "lamp.0"]]);
  // Keeping the same words in two distinct messages now exceeds the threshold.
  garden.locales["pl-PL"]["lamp.1"] = "Tekst: Repair broken lantern 1";
  assert.deepEqual(lint([attic, garden], { rules: ["english-words"] }), []);
});

test("learns only from the locales that a catalog has", () => {
  const catalogs = fixture();
  const attic = { "attic.lamp": source[lantern], "attic.tins": source["shed.tins"] };
  catalogs.push({ name: "attic", source: attic, locales: Object.fromEntries(["de-DE", "nl-NL", "pl-PL"].map((locale) =>
    [locale, Object.fromEntries(Object.entries(attic).map(([id, en]) => [id, swap(locale, en)]))])) });
  assert.deepEqual(lint(catalogs, { all: true }), []);
  catalogs[1].locales["pl-PL"]["attic.lamp"] = source[lantern];
  catalogs[1].locales["nl-NL"]["attic.lamp"] = swap("nl-NL", "Repair the broken lantern before breakfast.") + " Then call the gardener.";
  assert.deepEqual(lint(catalogs, { rules: ["untranslated"] }).map(({ locale, id }) => [locale, id]), [["pl-PL", "attic.lamp"]]);
});

test("leaves missing messages to the validator", () => {
  const catalogs = fixture();
  delete catalogs[0].locales["pl-PL"][lantern];
  const attic = { "attic.lamp": source[lantern] };
  catalogs.push({ name: "attic", source: attic, locales: Object.fromEntries(locales.filter((locale) => locale !== "sv-SE")
    .map((locale) => [locale, { "attic.lamp": swap(locale, source[lantern]) }])) });
  assert.deepEqual(lint(catalogs, { all: true }), []);
});

const press = (locale) => swap(locale, "The basket is almost full. Press ") + "Save basket" + swap(locale, " to keep these flowers.");

test("finds a button called by another name", () => {
  assert.deepEqual(find({ "nl-NL": { "shed.full": press("nl-NL") } }), [["button-name", "nl-NL", "shed.full"]]);
});

test("accepts a button name with another ending or one that many languages change", () => {
  const text = swap("fi-FI", source["shed.full"]).replace(swap("fi-FI", "Save basket"), (name) => name.slice(0, -1) + "xo");
  assert.deepEqual(find({ "fi-FI": { "shed.full": text } }), []);
  const several = Object.fromEntries(["da-DK", "nl-NL", "sv-SE"].map((locale) => [locale, { "shed.full": press(locale) }]));
  assert.deepEqual(find(several), []);
});

test("finds letters from another script", () => {
  const text = swap("ru-RU", source[kettle]);
  const look = text.search(/(?<=\p{L})[аео](?=\p{L})/u);
  const mixed = text.slice(0, look) + { а: "a", е: "e", о: "o" }[text[look]] + text.slice(look + 1);
  const only = { rules: ["wrong-letters"] };
  assert.deepEqual(find({ "ru-RU": { [kettle]: mixed } }, only), [["wrong-letters", "ru-RU", kettle]]);
  assert.deepEqual(find({ "da-DK": { [kettle]: swap("da-DK", source[kettle]) + " שלום" } }, only), [["wrong-letters", "da-DK", kettle]]);
  assert.deepEqual(find({ "zh-Hant": { [kettle]: swap("zh-Hant", source[kettle]) + "书" } }, only), [["wrong-letters", "zh-Hant", kettle]]);
});

test("finds a word from another language with the same script", () => {
  const text = swap("da-DK", source[kettle]) + " " + swap("it-IT", "breakfast");
  const [hit] = lint(fixture({ "da-DK": { [kettle]: text } }), { rules: ["wrong-letters"] });
  assert.deepEqual([hit?.locale, hit?.id], ["da-DK", kettle]);
  assert.match(hit.why, /spelled as in it-IT/u);
});

test("accepts a Latin unit with a local ending", () => {
  const text = swap("ru-RU", source["shed.size"]).replace(swap("ru-RU", "MB"), "MBдан");
  assert.deepEqual(find({ "ru-RU": { "shed.size": text } }, { rules: ["wrong-letters"] }), []);
});

test("finds an open bracket or quotation mark but not a legal reference", () => {
  assert.deepEqual(find({ "es-ES": { "shed.pick": swap("es-ES", source["shed.pick"]).replace(")", "") } }), [["brackets", "es-ES", "shed.pick"]]);
  const sign = swap("es-ES", source["shed.sign"]);
  assert.deepEqual(find({ "es-ES": { "shed.sign": sign.replace('"', "") } }), [["brackets", "es-ES", "shed.sign"]]);
  assert.deepEqual(find({ "es-ES": { "shed.sign": sign.replace('"', "«").replace('"', "") } }), [["brackets", "es-ES", "shed.sign"]]);
  assert.deepEqual(find({ "es-ES": { [kettle]: swap("es-ES", source[kettle]) + " c)" } }), []);
});

test("finds a doubled word unless a language doubles it on purpose", () => {
  const twice = (id) => swap("hu-HU", source[id]).replace(/^(\S+)/u, "$1 $1");
  const only = { rules: ["repeated-word"] };
  assert.deepEqual(find({ "hu-HU": { [kettle]: twice(kettle) } }, only), [["repeated-word", "hu-HU", kettle]]);
  const other = "garden.water.ladder.yellow";
  assert.deepEqual(find({ "hu-HU": { [kettle]: twice(kettle), [other]: twice(other) } }, only), []);
});

test("finds each doubled word in a message", () => {
  const only = { rules: ["repeated-word"] };
  const double = (locale, ...items) => items.reduce((text, item) =>
    text.replace(swap(locale, item), "$& $&"), swap(locale, source[kettle]));
  // Two languages double the first word. Only one also doubles the last.
  assert.deepEqual(find({ "hu-HU": { [kettle]: double("hu-HU", "yellow", "gardener") } }, only),
    [["repeated-word", "hu-HU", kettle], ["repeated-word", "hu-HU", kettle]]);
  const other = "garden.water.ladder.yellow";
  const first = swap("hu-HU", source[other]).replace(swap("hu-HU", "yellow"), "$& $&");
  assert.deepEqual(find({ "hu-HU": { [kettle]: double("hu-HU", "yellow", "gardener"), [other]: first } }, only),
    [["repeated-word", "hu-HU", kettle]]);
});

test("a pair repeated twice in one message counts as one message", () => {
  const text = "Bitte bitte lesen. Bitte bitte gehen.";
  const only = { rules: ["repeated-word"] };
  assert.deepEqual(find({ "de-DE": { [kettle]: text } }, only), [["repeated-word", "de-DE", kettle]]);
  assert.deepEqual(find({ "de-DE": { [kettle]: text, [lantern]: "Bitte bitte schauen." } }, only), []);
});

test("rejects an unknown rule", () => {
  assert.throws(() => lint(fixture(), { rules: ["spelling"] }), /Unknown rule spelling/u);
  assert.deepEqual(Object.keys(rules).filter((name) => Object.hasOwn(noisyRules, name)), []);
});

test("filters, prints JSON and fails only when asked", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [garden] = fixture({
    "es-ES": { "shed.pick": swap("es-ES", source["shed.pick"]).replace(")", "") },
    "fr-FR": { [kettle]: swap("fr-FR", "Water the yellow kettle.") },
    "de-DE": { [lantern]: swap("de-DE", source["garden.repair.lantern.wooden"]) },
  });
  const gate = { "gate.open": "Open the gate (or the door)" };
  const catalogs = [garden, { name: "gate", source: gate, locales: Object.fromEntries(locales.map((locale) =>
    [locale, { "gate.open": swap(locale, gate["gate.open"]).replace(locale === "es-ES" ? ")" : "", "") }])) }];
  for (const { name, source: english, locales: translations } of catalogs) {
    mkdirSync(join(root, name));
    const write = (file, value) => writeFileSync(join(root, name, file + ".json"), JSON.stringify(value));
    write("manifest", { source: "en-US", locales: Object.fromEntries(["en-US", "en-GB", ...locales].map((locale) => [locale, {}])) });
    write("en-US", english);
    for (const locale of locales) write(locale, translations[locale]);
  }
  const run = (...args) => spawnSync(process.execPath,
    [fileURLToPath(new URL("../tools/lint.mjs", import.meta.url)), "--root", root, ...args], { encoding: "utf8" });
  const ids = (...args) => JSON.parse(run("--json", ...args).stdout).map(({ id }) => id);

  const first = run("--json");
  assert.deepEqual(JSON.parse(first.stdout).map(({ id }) => id), [kettle, lantern, "shed.pick", "gate.open"]);
  assert.equal(run("--json").stdout, first.stdout);
  assert.deepEqual(ids("--locale", "fr-FR,de-DE"), [kettle, lantern]);
  assert.deepEqual(ids("--rule", "too-short"), [kettle]);
  assert.deepEqual(ids("--catalog", "gate"), ["gate.open"]);
  assert.deepEqual(ids("--prefix", "shed."), ["shed.pick"]);
  // The pair is listed once, under the other message.
  assert.deepEqual(ids("--prefix", "garden.repair.lantern.wooden"), [lantern]);

  const text = run("--catalog", "gate");
  assert.equal(text.status, 0);
  assert.match(text.stdout, /brackets {2}es-ES {2}gate {2}gate\.open[\s\S]*1 to check/u);
  assert.equal(run("--strict").status, 1);
  assert.equal(run("--strict", "--locale", "pl-PL").status, 0);
  for (const [args, message] of [
    [["--locale", "xx-XX"], /Unknown or English locale xx-XX/u],
    [["--catalog", "attic"], /Unknown catalog attic/u],
    [["--prefix", "attic."], /No ID starts with attic\./u],
    [["--locale="], /Empty --locale/u],
  ]) {
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});
