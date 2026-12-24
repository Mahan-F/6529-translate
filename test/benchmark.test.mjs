import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  categories, checkAnswerKey, expectedDecision, loadAnswerKey, loadCases, makePacket, mockReply, mockReviewers, passes,
  scoreReplies,
} from "../tools/benchmark.mjs";

const cases = loadCases();
const key = loadAnswerKey();
const seeds = Array.from({ length: 50 }, (_, index) => "seed-" + index);
const script = fileURLToPath(new URL("../tools/benchmark.mjs", import.meta.url));
const itemsOf = ({ prompt }) => JSON.parse(prompt.split("\n\nItems\n")[1]);
const repliesFrom = (reviewer, seed = "109") =>
  Object.fromEntries(passes.map((pass) => [pass, mockReply(cases, key, seed, pass, reviewer)]));
const metrics = [
  "caughtErrors", "missedErrors", "tieAgreement", "falseAlarms", "uncertain", "orderChanges", "positionFlips", "picksOfA",
];
const counts = (report) => metrics.map((metric) => [report[metric].count, report[metric].total]);

test("fixtures balance errors and acceptable pairs in every category", () => {
  assert.deepEqual(Object.keys(key), cases.map(({ id }) => id));
  assert.equal(cases.length, categories.length * 4);
  for (const category of categories) {
    const answers = Object.values(key).filter((answer) => answer.category === category);
    // Good versions use both stored slots equally.
    assert.deepEqual(answers.map(({ expected }) => expected).sort(), ["tie", "tie", "x", "y"], category);
  }
  for (const entry of cases) {
    assert.deepEqual(Object.keys(entry), ["id", "context", "source", "candidates"]);
    assert.deepEqual(Object.keys(entry.candidates), ["x", "y"]);
    assert.notEqual(entry.candidates.x, entry.candidates.y, entry.id);
    assert.ok(key[entry.id].explanation.length > 40, entry.id);
  }
});

test("candidate length does not reveal the better translation", () => {
  const errors = cases.filter(({ id }) => key[id].expected !== "tie");
  const longer = errors.filter(({ id, candidates: { x, y } }) =>
    key[id].expected === "x" ? x.length > y.length : y.length > x.length).length;
  assert.ok(longer >= errors.length * 0.3 && longer <= errors.length * 0.7, longer + " of " + errors.length);
});

test("prompts never contain answers, case IDs, the seed or the pass", () => {
  for (const seed of seeds) {
    for (const pass of passes) {
      const packet = makePacket(cases, seed, pass);
      for (const item of itemsOf(packet)) {
        assert.deepEqual(Object.keys(item), ["item", "context", "source", "A", "B"]);
      }
      const prompt = packet.prompt.toLowerCase();
      const secrets = Object.entries(key).flatMap(([id, { category, explanation }]) => [
        id, category, explanation, JSON.stringify(explanation).slice(1, -1),
      ]);
      for (const secret of [...secrets, seed, ...passes, "expected", "explanation", "category", "answer"]) {
        assert.ok(!prompt.includes(secret.toLowerCase()), secret);
      }
    }
  }
});

test("notes added to a case stay out of the prompt", () => {
  const annotated = cases.map((entry) => ({
    ...entry, expected: "LEAK", explanation: "LEAK", candidates: { ...entry.candidates, note: "LEAK" },
  }));
  for (const pass of passes) {
    assert.deepEqual(makePacket(annotated, "109", pass), makePacket(cases, "109", pass));
  }
});

test("a seed reproduces a packet and other seeds change both orders", () => {
  const layouts = seeds.map((seed) => {
    const packet = makePacket(cases, seed, "original");
    assert.deepEqual(makePacket(cases, seed, "original"), packet);
    assert.deepEqual(makePacket([...cases].reverse(), seed, "original"), packet, "File order must not matter");
    return packet.assignments;
  });
  assert.equal(new Set(layouts.map((layout) => layout.map(({ id }) => id).join())).size, seeds.length);
  for (const { id } of cases) {
    const first = layouts.filter((layout) => layout.find((entry) => entry.id === id).A === "x").length;
    assert.ok(first > 10 && first < 40, id + " shows x first for " + first + " of 50 seeds");
  }
});

test("the swapped pass changes only which candidate is A or B", () => {
  const swap = ({ A, B, ...rest }) => ({ ...rest, A: B, B: A });
  for (const seed of seeds) {
    const [original, swapped] = passes.map((pass) => makePacket(cases, seed, pass));
    assert.deepEqual(itemsOf(swapped), itemsOf(original).map(swap));
    assert.deepEqual(swapped.assignments, original.assignments.map(swap));
    assert.notEqual(original.packet, swapped.packet);
  }
  assert.throws(() => makePacket(cases, "109", "other"), /original or swapped/);
});

for (const [name, expected] of Object.entries({
  perfect: [[20, 20], [0, 20], [20, 20], [0, 20], [0, 40], [0, 20], [0, 20], [10, 20]],
  "position-biased": [[10, 20], [10, 20], [0, 20], [20, 20], [0, 40], [20, 20], [20, 20], [40, 40]],
  "overly-strict": [[20, 20], [0, 20], [0, 20], [20, 20], [0, 40], [0, 20], [0, 20], [20, 40]],
  "overly-lenient": [[0, 20], [20, 20], [20, 20], [0, 20], [0, 40], [0, 20], [0, 20], [0, 0]],
  hesitant: [[20, 20], [0, 20], [0, 20], [0, 20], [20, 40], [0, 20], [0, 20], [10, 20]],
})) {
  test("score the " + name + " mock reviewer", () => {
    // The totals hold for any seed because each pair appears in both orders.
    for (const seed of ["109", ...seeds]) {
      const report = scoreReplies(cases, key, seed, repliesFrom(mockReviewers[name], seed));
      assert.deepEqual(counts(report), expected, seed);
    }
  });
}

test("score each mistake in the right metric, category and pass", () => {
  const replies = repliesFrom(mockReviewers.perfect);
  const decide = (pass, id, choose) => {
    const assignment = makePacket(cases, "109", pass).assignments.find((entry) => entry.id === id);
    replies[pass].decisions[assignment.item] = choose(assignment);
  };
  const letterOf = (slot) => ({ A }) => A === slot ? "A" : "B";
  decide("original", "case-01", letterOf("y")); // Deadline error. Picks the bad version once.
  decide("swapped", "case-05", () => "tie"); // Negation error. Accepts the bad version once.
  decide("original", "case-03", () => "uncertain"); // Status error. Undecided once.
  for (const pass of passes) decide(pass, "case-02", () => "B"); // Plural tie. Follows position.
  decide("swapped", "case-04", letterOf("x")); // Label tie. Rejects one version once.

  const report = scoreReplies(cases, key, "109", replies);
  assert.deepEqual(counts(report).slice(0, 7),
    [[17, 20], [2, 20], [17, 20], [3, 20], [1, 40], [5, 20], [2, 20]]);
  assert.equal(report.missedErrors.rate, 0.1);
  assert.equal(report.uncertain.rate, 0.025);
  const perCategory = (metric) => categories.map((category) => report.byCategory[category][metric].count);
  assert.deepEqual(perCategory("missedErrors"), [1, 1, 0, 0, 0]);
  assert.deepEqual(perCategory("falseAlarms"), [0, 0, 2, 0, 1]);
  assert.deepEqual(perCategory("uncertain"), [0, 0, 0, 1, 0]);
  assert.deepEqual(report.disagreements.map(({ id, pass }) => id + " " + pass).sort(), [
    "case-01 original", "case-02 original", "case-02 swapped", "case-03 original", "case-04 swapped", "case-05 swapped",
  ]);
  for (const { id, explanation } of report.disagreements) assert.equal(explanation, key[id].explanation);
});

test("a rate without any judgments is null", () => {
  const report = scoreReplies(cases, key, "109", repliesFrom(() => "uncertain"));
  assert.deepEqual(report.uncertain, { count: 40, total: 40, rate: 1 });
  assert.deepEqual(report.picksOfA, { count: 0, total: 0, rate: null });
});

test("reject incomplete, invalid or mismatched replies", () => {
  const change = (edit) => {
    const replies = repliesFrom(mockReviewers.perfect);
    edit(replies);
    return () => scoreReplies(cases, key, "109", replies);
  };
  assert.throws(change(({ original }) => { delete original.decisions["item-01"]; }), /every item once/);
  assert.throws(change(({ original }) => { original.decisions["item-99"] = "A"; }), /every item once/);
  assert.throws(change(({ swapped }) => { swapped.decisions["item-01"] = "a"; }), /Unknown decision/);
  assert.throws(change(({ swapped }) => { delete swapped.decisions; }), /Missing decisions/);
  assert.throws(change((replies) => { replies.swapped = replies.original; }), /another seed, pass or fixture/);
  assert.throws(change((replies) => { delete replies.swapped; }), /another seed, pass or fixture/);
  assert.throws(() => scoreReplies(cases, key, "110", repliesFrom(mockReviewers.perfect)), /another seed/);
  assert.throws(() => scoreReplies(cases.slice(1), key, "109", {}), /Answer key and cases differ/);
});

const invalidEntries = [
  ["an uppercase verdict", (entry) => ({ ...entry, expected: "X" }),
    /case-01: "expected" must be one of x, y, tie\. Found "X"/],
  ["a missing verdict", ({ expected, ...entry }) => entry, /case-01: "expected" .*Found undefined/],
  ["a verdict in an array", (entry) => ({ ...entry, expected: ["x"] }), /case-01: "expected" .*Found \["x"\]/],
  ["an unknown category", (entry) => ({ ...entry, category: "deadlines" }), /case-01: "category" .*Found "deadlines"/],
  ["a missing category", ({ category, ...entry }) => entry, /case-01: "category" .*Found undefined/],
  ["a missing explanation", ({ explanation, ...entry }) => entry, /case-01: "explanation" must be a non-blank string/],
  ["a blank explanation", (entry) => ({ ...entry, explanation: " \n\t" }), /case-01: "explanation" must be/],
  ["an explanation that is not text", (entry) => ({ ...entry, explanation: 42 }), /case-01: "explanation" must be/],
  ["a null entry", () => null, /case-01: entry must be an object/],
  ["an array entry", () => [], /case-01: entry must be an object/],
];
const withInvalid = (edit) => ({ ...key, "case-01": edit(key["case-01"]) });

test("reject invalid answer key entries before scoring or mocking", () => {
  const replies = repliesFrom(mockReviewers.perfect);
  assert.doesNotThrow(() => checkAnswerKey(cases, key));
  for (const [name, edit, message] of invalidEntries) {
    const invalid = withInvalid(edit);
    assert.throws(() => checkAnswerKey(cases, invalid), message, name);
    assert.throws(() => scoreReplies(cases, invalid, "109", replies), message, name);
    assert.throws(() => mockReply(cases, invalid, "109", "original", () => "A"), message, name);
  }
  for (const invalid of [null, []]) {
    assert.throws(() => checkAnswerKey(cases, invalid), /Answer key must be an object/);
  }
});

test("an invalid verdict never becomes a decision", () => {
  const assignment = { id: "case-01", A: "x", B: "y" };
  const decide = (expected) => expectedDecision(assignment, { "case-01": { expected } });
  assert.deepEqual(["x", "y", "tie"].map(decide), ["A", "B", "tie"]);
  for (const expected of ["X", "Y", "TIE", "x ", "A", "", null, undefined]) {
    assert.throws(() => decide(expected), /case-01: "expected" must be one of/);
  }
  assert.throws(() => expectedDecision(assignment, {}), /case-01: "expected" must be one of/);
});

test("the command line rejects an invalid answer key but still prints prompts", () => {
  // The script finds its fixtures relative to itself, so a copy can use another key.
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "blind-meaning-")));
  try {
    const fixtures = join(directory, "benchmarks", "blind-meaning");
    const keyFile = join(fixtures, "answer-key.json");
    const copy = join(directory, "tools", "benchmark.mjs");
    mkdirSync(join(directory, "tools"));
    cpSync(script, copy);
    cpSync(fileURLToPath(new URL("../benchmarks/blind-meaning/", import.meta.url)), fixtures, { recursive: true });
    const run = (...args) => spawnSync(process.execPath, [copy, ...args], { encoding: "utf8" });
    const replies = repliesFrom(mockReviewers.perfect);
    const files = passes.map((pass) => join(directory, pass + ".json"));
    passes.forEach((pass, index) => writeFileSync(files[index], JSON.stringify(replies[pass])));
    const commands = [["score", ...files, "--seed", "109"], ["dry-run"]];
    for (const command of commands) assert.equal(run(...command).status, 0, command[0]);

    for (const [name, edit, message] of invalidEntries) {
      writeFileSync(keyFile, JSON.stringify(withInvalid(edit)));
      for (const command of commands) {
        const result = run(...command);
        assert.equal(result.status, 1, command[0] + " with " + name);
        assert.equal(result.stdout, "", command[0] + " with " + name);
        assert.match(result.stderr, message, command[0] + " with " + name);
      }
    }

    const checkPrompts = () => {
      for (const pass of passes) {
        const result = run("prompt", pass, "--seed", "109");
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, makePacket(cases, "109", pass).prompt + "\n");
      }
    };
    for (const text of [JSON.stringify(withInvalid(() => null)), '{"unrelated":true}', "not JSON"]) {
      writeFileSync(keyFile, text);
      checkPrompts();
    }
    rmSync(keyFile);
    checkPrompts();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the dry run is reproducible with the network blocked", () => {
  const block = "data:text/javascript," + encodeURIComponent(
    'import net from "node:net"; const fail = () => process.exit(9);' +
    "net.Socket.prototype.connect = fail; globalThis.fetch = fail;");
  const run = (...args) =>
    execFileSync(process.execPath, ["--import", block, script, "dry-run", ...args], { encoding: "utf8" });
  const output = run();
  assert.equal(output, run("--seed", "109"));
  assert.match(output, /^Dry run with mock reviewers\. Seed 109, 20 cases, 40 judgments each\. No API calls\.\n/);
  const rows = output.trim().split("\n").slice(4);
  assert.deepEqual(rows.map((line) => line.split(" | ")[0].slice(2)), Object.keys(mockReviewers));
  assert.equal(rows[1], "| position-biased | 10/20 (50%) | 10/20 (50%) | 0/20 (0%) | 20/20 (100%) " +
    "| 0/40 (0%) | 20/20 (100%) | 20/20 (100%) | 40/40 (100%) |");
  // Prove that the block stops a request.
  for (const request of ['fetch("http://127.0.0.1")', 'process.getBuiltinModule("net").connect(80, "127.0.0.1")']) {
    assert.equal(spawnSync(process.execPath, ["--import", block, "-e", request]).status, 9, request);
  }
});

test("the command line prints blind prompts and scores saved replies", () => {
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  for (const pass of passes) {
    assert.equal(run("prompt", pass, "--seed", "7").stdout, makePacket(cases, "7", pass).prompt + "\n");
  }
  const directory = mkdtempSync(join(tmpdir(), "blind-meaning-"));
  try {
    const replies = repliesFrom(mockReviewers["overly-strict"], "7");
    const files = passes.map((pass) => join(directory, pass + ".json"));
    passes.forEach((pass, index) => writeFileSync(files[index], JSON.stringify(replies[pass])));
    assert.deepEqual(JSON.parse(run("score", ...files, "--seed", "7").stdout), scoreReplies(cases, key, "7", replies));
    const wrongSeed = run("score", ...files);
    assert.equal(wrongSeed.status, 1);
    assert.match(wrongSeed.stderr, /another seed, pass or fixture/);
    const duplicateFile = join(directory, "duplicate.json");
    const rawOriginal = JSON.stringify(replies.original).replace('"item-01":"', '"item-01":"tie","item-01":"');
    writeFileSync(duplicateFile, rawOriginal);
    const dupRun = run("score", duplicateFile, files[1], "--seed", "7");
    assert.equal(dupRun.status, 1);
    assert.match(dupRun.stderr, /Duplicate JSON key "item-01"/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const args of [
    [], ["prompt"], ["prompt", "other"], ["score", "one.json"],
    ["dry-run", "--seed", ""], ["dry-run", "--seed", "   "], ["dry-run", "--seed", "1", "--seed", "2"],
  ]) {
    assert.equal(run(...args).status, 1);
  }
});
