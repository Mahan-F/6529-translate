import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogRoot } from "./catalog.mjs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

const cache = new Map();
function messages(catalog, name) {
  const key = catalog + "/" + name;
  if (!cache.has(key)) {
    cache.set(key, JSON.parse(readFileSync(new URL(name + ".json", catalogRoot(catalog)), "utf8")));
  }
  return cache.get(key);
}

const fileKeys = ["locale", "sourceLocale", "status", "license", "senses"];
const senseKeys = [
  "id", "label", "glossaryTerm", "sourceForms", "meaning", "decision", "targetForms",
  "guidance", "contrastWith", "catalogIds", "example", "exceptions", "firstTimeReader",
];

function checkKeys(value, keys, where) {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), where + " must be an object");
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), where + " has missing or unknown fields");
}

function checkText(value, where) {
  assert.ok(typeof value === "string" && value !== "" && value === value.trim(), where + " needs trimmed text");
}

function checkList(value, where, allowEmpty = false) {
  assert.ok(Array.isArray(value) && (allowEmpty || value.length > 0), where + " needs a list");
  value.forEach((item) => checkText(item, where));
  assert.equal(new Set(value).size, value.length, where + " has duplicates");
}

// Find a message in a locale, or in the locale its manifest entry inherits from.
// These are the two ways a manifest declares UK fallback. Every other locale must
// contain the message itself. inheritedFrom is null for the locale's own text.
export function resolveMessage(ref, locale, manifest, entriesFor) {
  const id = ref.slice(ref.indexOf("/") + 1);
  const own = entriesFor(locale);
  if (Object.hasOwn(own, id)) return { text: own[id], inheritedFrom: null };
  const { inherits, status } = manifest.locales[locale] ?? {};
  const parent = inherits ?? (status === "inherited" ? manifest.source : null);
  assert.ok(parent, `${ref} is missing from ${locale}`);
  const inherited = entriesFor(parent);
  assert.ok(Object.hasOwn(inherited, id), `${ref} is missing from ${locale} and ${parent}`);
  return { text: inherited[id], inheritedFrom: parent };
}

// Resolve "catalog/message.id" to the current text in both locales.
// inheritedFrom names the locale that supplied the target text by fallback, or is null.
export function lookupMessage(ref, sourceLocale, locale) {
  const slash = ref.indexOf("/");
  assert.ok(slash > 0, ref + " must look like catalog/message.id");
  const catalog = ref.slice(0, slash);
  const manifest = messages(catalog, "manifest");
  const [source, target] = [sourceLocale, locale]
    .map((name) => resolveMessage(ref, name, manifest, (from) => messages(catalog, from)));
  return { source: source.text, target: target.text, inheritedFrom: target.inheritedFrom };
}

export function checkSenses(data) {
  checkKeys(data, fileKeys, "Sense file");
  const { locale, sourceLocale } = data;
  checkText(locale, "locale");
  assert.equal(Intl.getCanonicalLocales(locale)[0], locale);
  assert.equal(sourceLocale, "en-US");
  assert.notEqual(locale, sourceLocale);
  assert.equal(data.status, "prototype");
  assert.equal(data.license, "CC0-1.0");
  assert.ok(Array.isArray(data.senses) && data.senses.length > 0, "senses needs a list");

  const terms = JSON.parse(read("glossary/terms.json"));
  const ids = data.senses.map((sense) => sense?.id);
  const seen = { id: new Set(), label: new Set(), meaning: new Set() };
  const claim = (kind, value) => {
    assert.ok(!seen[kind].has(value), `Two senses share the ${kind} ${value}`);
    seen[kind].add(value);
  };

  // Check IDs first, so a duplicate is not reported as a broken contrast.
  for (const id of ids) claim("id", id);
  for (const sense of data.senses) {
    const name = sense?.id ?? "Sense";
    checkKeys(sense, senseKeys, name);
    for (const key of ["id", "label", "meaning", "guidance"]) checkText(sense[key], `${name} ${key}`);
    assert.match(sense.id, /^[a-z][a-z0-9-]*$/u);
    for (const key of ["label", "meaning"]) claim(key, sense[key]);
    assert.ok(
      sense.glossaryTerm === null || (typeof sense.glossaryTerm === "string" && Object.hasOwn(terms, sense.glossaryTerm)),
      name + " glossaryTerm must be null or a key in glossary/terms.json",
    );
    assert.ok(["keep", "translate"].includes(sense.decision), name + " decision must be keep or translate");
    checkList(sense.sourceForms, name + " sourceForms");
    checkList(sense.targetForms, name + " targetForms");
    // "keep" means every target form is an English form. "translate" means none is.
    const shared = sense.targetForms.filter((form) => sense.sourceForms.includes(form));
    assert.equal(shared.length, sense.decision === "keep" ? sense.targetForms.length : 0,
      name + " targetForms do not match its decision");

    checkList(sense.contrastWith, name + " contrastWith", true);
    for (const other of sense.contrastWith) {
      assert.ok(other !== sense.id && ids.includes(other), `${name} contrasts with unknown sense ${other}`);
    }

    // One message can show several senses, so references are only unique within a sense.
    checkList(sense.catalogIds, name + " catalogIds");
    for (const ref of sense.catalogIds) lookupMessage(ref, sourceLocale, locale);
    const exceptionIds = new Set();
    assert.ok(Array.isArray(sense.exceptions), name + " exceptions needs a list");
    for (const exception of sense.exceptions) {
      checkKeys(exception, ["rule", "catalogIds"], name + " exception");
      checkText(exception.rule, name + " exception rule");
      checkList(exception.catalogIds, name + " exception catalogIds");
      for (const ref of exception.catalogIds) {
        assert.ok(!sense.catalogIds.includes(ref), `${ref} is both an example and an exception of ${name}`);
        assert.ok(!exceptionIds.has(ref), `${ref} is in two exceptions of ${name}`);
        exceptionIds.add(ref);
        lookupMessage(ref, sourceLocale, locale);
      }
    }

    checkKeys(sense.example, ["source", "target"], name + " example");
    checkText(sense.example.source, name + " example source");
    checkText(sense.example.target, name + " example target");
    checkKeys(sense.firstTimeReader, ["control", "reading", "actual", "recommendation"], name + " firstTimeReader");
    for (const [key, value] of Object.entries(sense.firstTimeReader)) checkText(value, `${name} ${key}`);
    assert.ok(sense.catalogIds.includes(sense.firstTimeReader.control),
      name + " firstTimeReader control must be one of its catalogIds");
  }
  return data;
}

export function loadSenses(locale = "pt-BR") {
  assert.match(locale, /^[A-Za-z0-9-]+$/u, "Choose a locale tag such as pt-BR");
  const text = read(`glossary/senses/${locale}.json`);
  const data = JSON.parse(text);
  // Canonical formatting makes duplicate keys visible, as in the catalogs.
  assert.equal(text, JSON.stringify(data, null, 2) + "\n", "Use two spaces, a final newline and no duplicate keys");
  assert.equal(data.locale, locale, "The locale must match the file name");
  return checkSenses(data);
}

// Match a sense ID, a listed message ID, or whole words in an English or target form.
// Returns every match in file order. A message listed under two senses returns both.
export function findSenses(data, query) {
  const wanted = query.trim().toLowerCase();
  assert.ok(wanted, "Enter a word, sense ID or message ID");
  return data.senses.filter((sense) => {
    const refs = [...sense.catalogIds, ...sense.exceptions.flatMap((exception) => exception.catalogIds)]
      .map((ref) => ref.toLowerCase());
    return sense.id === wanted ||
      refs.some((ref) => ref === wanted || ref.slice(ref.indexOf("/") + 1) === wanted) ||
      [...sense.sourceForms, ...sense.targetForms]
        .some((form) => ` ${form.toLowerCase()} `.includes(` ${wanted} `));
  });
}

export function formatSenses(data, senses = data.senses) {
  const cell = (value) => value.replaceAll("|", "\\|").replace(/\s*\n\s*/gu, " ");
  const table = (refs) => [
    `| Message | ${data.sourceLocale} | ${data.locale} |`,
    "| --- | --- | --- |",
    ...refs.map((ref) => {
      const { source, target, inheritedFrom } = lookupMessage(ref, data.sourceLocale, data.locale);
      const origin = inheritedFrom ? ` (inherited from ${inheritedFrom})` : "";
      return `| \`${ref}\` | ${cell(source)} | ${cell(target)}${origin} |`;
    }),
  ];
  const lines = [`# ${data.locale} sense sheet (${data.status})`];
  for (const sense of senses) {
    const reader = sense.firstTimeReader;
    lines.push(
      "", `## ${sense.label}`, "",
      `- Sense: \`${sense.id}\``,
      `- Meaning: ${sense.meaning}`,
      `- ${sense.decision === "keep" ? "Keep in English" : "Translate"}: ${sense.targetForms.join(", ")}`,
      `- Guidance: ${sense.guidance}`,
      `- Do not confuse with: ${sense.contrastWith.join(", ") || "none listed"}`,
      `- Fictional example (${data.sourceLocale}): ${sense.example.source}`,
      `- Fictional example (${data.locale}): ${sense.example.target}`,
      "", ...table(sense.catalogIds),
    );
    for (const { rule, catalogIds } of sense.exceptions) {
      lines.push("", `Exception: ${rule}`, "", ...table(catalogIds));
    }
    lines.push(
      "", `First-time reader, \`${reader.control}\``, "",
      `- Likely reading: ${reader.reading}`,
      `- What the control does: ${reader.actual}`,
      `- Recommendation: ${reader.recommendation}`,
    );
  }
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [locale, ...words] = process.argv.slice(2);
    const data = loadSenses(locale);
    const senses = words.length ? findSenses(data, words.join(" ")) : data.senses;
    assert.ok(senses.length > 0, `No ${data.locale} sense matches "${words.join(" ")}"`);
    console.log(formatSenses(data, senses));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
