import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeBrief } from "../tools/brief.mjs";

const script = fileURLToPath(new URL("../tools/brief.mjs", import.meta.url));
const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const run = (...args) => spawnSync(process.execPath, [script, ...args], {
  encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
});
const session = "chainIdentity.session.";
const locales = (catalog) => JSON.parse(read("catalogs/" + catalog + "/manifest.json")).locales;
const inherits = (entry) => entry.status === "inherited" || entry.inherits === "en-US";

test("a brief without a prefix keeps its shape, content and CLI output", () => {
  for (const [locale, catalog] of [["tr-TR", "sitewide"], ["en-GB", "sitewide"], ["en-GB", "artwork-share"], ["pt-BR"]]) {
    const directory = "catalogs/" + (catalog ?? "header-search") + "/";
    const expected = {
      target: locale,
      brief: read("BRIEF.md").trim(),
      glossary: JSON.parse(read("glossary/terms.json")),
      context: JSON.parse(read(directory + "context.json")),
      source: JSON.parse(read(directory + "en-US.json")),
      current: JSON.parse(read(directory + locale + ".json")),
      inheritsSource: inherits(locales(catalog ?? "header-search")[locale]),
    };
    // Compare serialized text so that a change in key order also fails.
    const text = JSON.stringify(expected, null, 2);
    assert.ok(JSON.stringify(makeBrief(locale, catalog), null, 2) === text, locale);
    const result = run(...[locale, catalog].filter(Boolean));
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout === text + "\n", locale + " CLI");
  }
});

test("an exact group returns only its messages with the shared guidance", () => {
  const full = makeBrief("tr-TR", "sitewide");
  const brief = makeBrief("tr-TR", "sitewide", { prefix: session });
  const ids = Object.keys(full.source).filter((id) => id.startsWith(session));
  assert.ok(ids.includes(session + "heading"));
  assert.deepEqual(Object.keys(brief.source), ids);
  assert.deepEqual(Object.keys(brief.current), ids);
  for (const id of ids) {
    assert.equal(brief.source[id], full.source[id]);
    assert.equal(brief.current[id], full.current[id]);
  }
  assert.equal(brief.prefix, session);
  assert.equal(brief.brief, full.brief);
  assert.deepEqual(brief.glossary, full.glossary);
  assert.equal(brief.context.usage, full.context.usage);
  assert.equal(Object.hasOwn(brief, "origin"), false);

  const result = run("tr-TR", "sitewide", "--prefix", session);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, JSON.stringify(brief, null, 2) + "\n");
});

test("a broad group spans screens and keeps their notes in source order", () => {
  const full = makeBrief("tr-TR", "sitewide");
  const brief = makeBrief("tr-TR", "sitewide", { prefix: "chainIdentity." });
  const ids = Object.keys(full.source).filter((id) => id.startsWith("chainIdentity."));
  assert.ok(ids.some((id) => id.startsWith(session)) && ids.some((id) => id.startsWith("chainIdentity.wallets.")));
  assert.deepEqual(Object.keys(brief.source), ids);
  assert.deepEqual(Object.keys(brief.current), ids);

  const notes = Object.keys(brief.context.controlGroups);
  assert.deepEqual([...notes].sort(),
    Object.keys(full.context.controlGroups).filter((id) => id.startsWith("chainIdentity.")).sort());
  const position = (note) => ids.findIndex((id) => id === note || id.startsWith(note + "."));
  const positions = notes.map(position);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
});

test("a narrow prefix keeps notes for its parent group and drops unrelated ones", () => {
  const { context } = makeBrief("de-DE", "sitewide", { prefix: "profileCms.interactive.look" });
  assert.deepEqual(Object.keys(context.controlGroups), ["profileCms.interactive"]);
  assert.deepEqual(Object.keys(makeBrief("de-DE", "sitewide", { prefix: "waves.streamControls.peer." }).context.areas), ["waves"]);

  const id = "ai.models.howToRead.memory";
  assert.deepEqual(Object.keys(makeBrief("de-DE", "sitewide", { prefix: id }).context.protectedParts), [id]);

  const saving = makeBrief("de-DE", "artwork-share", { prefix: "saveToDevice.f" }).context;
  assert.deepEqual(saving.additionalKeys, ["saveToDevice.failed"]);
  assert.ok(Object.keys(saving.notes).every((key) => key === "saveToDevice.failed"));
  assert.ok(saving.parameters.title);
});

// UK wording and status can change, so read the expected origins from the files.
test("UK briefs report the origins recorded in the current catalogs", () => {
  for (const [catalog, prefix] of [
    ["sitewide", "chainIdentity.profile."], ["sitewide", session], ["header-search", "headerSearch."],
    ["artwork-share", "artworkShare."], ["page-share", "headerShare."],
  ]) {
    const where = catalog + " " + prefix;
    const entry = locales(catalog)["en-GB"];
    const source = JSON.parse(read("catalogs/" + catalog + "/en-US.json"));
    const uk = JSON.parse(read("catalogs/" + catalog + "/en-GB.json"));
    const ids = Object.keys(source).filter((id) => id.startsWith(prefix));
    const brief = makeBrief("en-GB", catalog, { prefix });
    assert.deepEqual(Object.keys(brief.source), ids, where);
    assert.deepEqual(brief.current, Object.fromEntries(Object.entries(uk).filter(([id]) => id.startsWith(prefix))), where);
    assert.equal(brief.inheritsSource, inherits(entry), where);
    if (!inherits(entry)) {
      assert.equal(Object.hasOwn(brief, "origin"), false, where);
      continue;
    }
    // Inherited artwork and page sharing files are full copies of US English.
    const copied = entry.status === "inherited" && catalog !== "header-search";
    assert.deepEqual(brief.origin, Object.fromEntries(ids.map((id) =>
      [id, !copied && Object.hasOwn(uk, id) ? "explicit" : "inherited"])), where);
  }
});

test("fixed UK entries cover inherited, explicit and matching wording", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "brief-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, value) => writeFileSync(join(root, file), JSON.stringify(value));
  const addCatalog = (catalog, entry, source, uk) => {
    const directory = "catalogs/" + catalog + "/";
    mkdirSync(join(root, directory), { recursive: true });
    write(directory + "manifest.json", { source: "en-US", locales: { "en-US": { status: "source" }, "en-GB": entry } });
    write(directory + "context.json", {});
    write(directory + "en-US.json", source);
    write(directory + "en-GB.json", uk);
  };

  // The tools find catalogs relative to themselves, so copies use the fixture.
  for (const directory of ["tools", "glossary"]) mkdirSync(join(root, directory));
  for (const file of ["brief.mjs", "catalog.mjs"]) {
    copyFileSync(new URL("../tools/" + file, import.meta.url), join(root, "tools", file));
  }
  writeFileSync(join(root, "BRIEF.md"), "Brief\n");
  write("glossary/terms.json", {});

  addCatalog("sitewide", { status: "draft", inherits: "en-US" }, {
    "plain.open": "Open", "plain.close": "Close",
    "mixed.color": "Color", "mixed.save": "Save", "mixed.cancel": "Cancel",
  }, { "mixed.color": "Colour", "mixed.save": "Save" });
  addCatalog("header-search", { status: "inherited" },
    { "headerSearch.color": "Color", "headerSearch.clear": "Clear" }, { "headerSearch.color": "Colour" });
  const sharing = { "artworkShare.copy": "Copy", "artworkShare.copied": "Copied" };
  addCatalog("artwork-share", { status: "inherited" }, sharing, sharing);

  const fixture = await import(pathToFileURL(join(root, "tools", "brief.mjs")));
  const check = (catalog, prefix, current, origin) => {
    const brief = fixture.makeBrief("en-GB", catalog, { prefix });
    assert.deepEqual(brief.current, current, prefix);
    assert.deepEqual(brief.origin, origin, prefix);
  };

  check("sitewide", "plain.", {}, { "plain.open": "inherited", "plain.close": "inherited" });
  // "Save" matches US English and is still an explicit choice.
  check("sitewide", "mixed.", { "mixed.color": "Colour", "mixed.save": "Save" },
    { "mixed.color": "explicit", "mixed.save": "explicit", "mixed.cancel": "inherited" });
  check("header-search", "headerSearch.", { "headerSearch.color": "Colour" },
    { "headerSearch.color": "explicit", "headerSearch.clear": "inherited" });
  check("artwork-share", "artworkShare.", sharing,
    { "artworkShare.copy": "inherited", "artworkShare.copied": "inherited" });
});

test("a prefix that matches nothing reports the catalog and prefix", () => {
  const message = 'No message IDs in sitewide start with "chainIdentity.sesion."';
  assert.throws(() => makeBrief("tr-TR", "sitewide", { prefix: "chainIdentity.sesion." }), { message });
  const result = run("tr-TR", "sitewide", "--prefix", "chainIdentity.sesion.");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith(message + "\nUsage: "));
});

test("invalid arguments fail with a short message and usage", () => {
  for (const prefix of ["", " ", null, 5]) {
    assert.throws(() => makeBrief("tr-TR", "sitewide", { prefix }), /as the prefix/);
  }
  for (const [args, message] of [
    [[], /Choose a locale/],
    [["xx-XX", "sitewide"], /Choose a locale/],
    [["tr-TR", "unknown"], /Unknown catalog unknown/],
    [["tr-TR", "sitewide", session], /Unexpected argument chainIdentity\.session\./],
    [["tr-TR", "sitewide", "--prefix"], /--prefix/],
    [["tr-TR", "sitewide", "--prefix="], /as the prefix/],
    [["tr-TR", "sitewide", "--prefix", "a.", "--prefix", "b."], /Use --prefix once/],
    [["tr-TR", "sitewide", "--prefx", session], /Unknown option '--prefx'/],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
    assert.match(result.stderr, /^Usage: node tools\/brief\.mjs/mu);
    assert.doesNotMatch(result.stderr, /^\s+at /mu);
  }
});
