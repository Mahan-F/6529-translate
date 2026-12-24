import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { catalogRoot } from "./catalog.mjs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const json = (file) => JSON.parse(read(file));

// Notes can name one message or a whole group. Keep every note that covers a
// selected ID, including the notes for its parent groups, in source order.
function notesFor(ids, notes) {
  const selected = {};
  for (const id of ids) {
    const parts = id.split(".");
    for (let length = 1; length <= parts.length; length++) {
      const key = parts.slice(0, length).join(".");
      if (Object.hasOwn(notes, key)) selected[key] = notes[key];
    }
  }
  return selected;
}

function filterBrief(brief, catalog, prefix, copiesSource) {
  assert.ok(typeof prefix === "string" && prefix.trim(), "Give a message ID or the start of one as the prefix");
  const ids = Object.keys(brief.source).filter((id) => id.startsWith(prefix));
  assert.ok(ids.length, `No message IDs in ${catalog} start with ${JSON.stringify(prefix)}`);
  const pick = (entries) => Object.fromEntries(
    ids.filter((id) => Object.hasOwn(entries, id)).map((id) => [id, entries[id]]));

  // Purpose, usage, parameters and examples apply to the whole catalog.
  const context = { ...brief.context };
  for (const field of ["areas", "notes", "controlGroups", "protectedParts"]) {
    if (context[field]) context[field] = notesFor(ids, context[field]);
  }
  if (context.additionalKeys) {
    context.additionalKeys = ids.filter((id) => brief.context.additionalKeys.includes(id));
  }

  const filtered = { ...brief, prefix, context, source: pick(brief.source), current: pick(brief.current) };
  if (brief.inheritsSource) {
    filtered.origin = Object.fromEntries(ids.map((id) => [
      id, !copiesSource && Object.hasOwn(brief.current, id) ? "explicit" : "inherited",
    ]));
  }
  return filtered;
}

export function makeBrief(target, catalog = "header-search", { prefix } = {}) {
  const directory = catalogRoot(catalog);
  const catalogJson = (file) => JSON.parse(readFileSync(new URL(file, directory), "utf8"));
  const manifest = catalogJson("manifest.json");
  assert.ok(Object.hasOwn(manifest.locales, target), "Choose a locale in the selected manifest");
  assert.equal(Intl.getCanonicalLocales(target)[0], target);
  const brief = {
    target,
    brief: read("BRIEF.md").trim(),
    glossary: json("glossary/terms.json"),
    context: catalogJson("context.json"),
    source: catalogJson("en-US.json"),
    current: catalogJson(target + ".json"),
    inheritsSource: manifest.locales[target].status === "inherited" ||
      manifest.locales[target].inherits === manifest.source,
  };
  if (prefix === undefined) return brief;
  // An inherited search file holds only overrides. The other inherited files
  // are full copies of US English, so their entries are not UK wording.
  const copiesSource = manifest.locales[target].status === "inherited" && catalog !== "header-search";
  return filterBrief(brief, catalog, prefix, copiesSource);
}

const usage = "Usage: node tools/brief.mjs <locale> [catalog] [--prefix <message ID prefix>]";

function run(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { prefix: { type: "string", multiple: true } },
  });
  assert.ok(positionals.length, "Choose a locale");
  assert.ok(positionals.length <= 2, "Unexpected argument " + positionals[2]);
  assert.ok(!values.prefix || values.prefix.length === 1, "Use --prefix once");
  const [target, catalog] = positionals;
  return makeBrief(target, catalog, { prefix: values.prefix?.[0] });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
  } catch (error) {
    if (error.code !== "ERR_ASSERTION" && !error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    console.error(error.message + "\n" + usage);
    process.exitCode = 1;
  }
}
