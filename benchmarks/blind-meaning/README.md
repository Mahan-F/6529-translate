# Blind meaning benchmark

Test whether a reviewer catches translations that change the meaning and
also accepts two correct ways to say the same thing. The reviewer can be
a person or a model. The benchmark covers US English to Spanish (`en-US`
to `es-ES`). All examples are fictional and separate from the production
[catalogs](../../catalogs/).

There are 20 pairs. Each category has two pairs with one meaningful error
and two pairs where both versions are acceptable. The categories are
deadline, negation, singular and plural, status transition, and screen
reader label.

## Try the scorer

Run from the repository root with Node.js 22 or later. No install, account
or network connection is needed.

```sh
node tools/benchmark.mjs dry-run
```

The dry run scores five mock reviewers. The mocks know the answers. Their
numbers show how the metrics behave and say nothing about a real model.

## Test a reviewer

1. Create one prompt for each pass. Use the same seed for both. Git ignores
   the `dist` directory.

   ```sh
   mkdir -p dist
   node tools/benchmark.mjs prompt original --seed 109 > dist/original.txt
   node tools/benchmark.mjs prompt swapped --seed 109 > dist/swapped.txt
   ```

2. Give each prompt to the reviewer in a fresh context. Keep this repository,
   the seed and the other pass out of reach. An agent with a checkout can
   read the answer key.
3. Save each JSON reply unchanged, then score the pair.

   ```sh
   node tools/benchmark.mjs score dist/original.json dist/swapped.json --seed 109
   ```

The report lists each disagreement with its explanation. A packet ID in the
reply stops you from scoring it with the wrong seed, pass or fixture.

## How blinding works

- [cases.json](cases.json) holds the context, English source and two
  translations. [answer-key.json](answer-key.json) holds the category,
  expected result and explanation. The prompt builder never receives the key.
- The seed sets the item order and which translation is A. The swapped pass
  keeps the items in place and reverses A and B in every pair.
- The prompt shows neutral item numbers. It omits case IDs, categories, the
  seed and the name of the pass.

## Read the score

Every pair is judged twice, so there are 20 judgments of error pairs and
20 of acceptable pairs.

| Metric | Meaning |
| --- | --- |
| `caughtErrors` | Error pairs where the reviewer chose the correct version |
| `missedErrors` | Error pairs where the reviewer chose the wrong version or a tie |
| `tieAgreement` | Acceptable pairs marked as a tie |
| `falseAlarms` | Acceptable pairs where the reviewer rejected one version |
| `uncertain` | All judgments marked uncertain. These are neither missed errors nor false alarms |
| `orderChanges` | Pairs where the result changed after the swap, including a change to or from tie or uncertain |
| `positionFlips` | Pairs where the reviewer chose the same letter twice and therefore opposite versions |
| `picksOfA` | Share of A among all A or B decisions. A reviewer who ignores position picks A half the time |

Read missed errors together with uncertain decisions. A reviewer who is
always uncertain misses nothing and catches nothing.

## Limits

- This is a small sample in one language. One judgment moves an error or
  tie rate by five points. Do not use it to rank models with close scores.
- AI assistance was used to write the pairs and explanations. No review by
  a Spanish speaker is recorded yet.
- The answer key is public. A model may have seen it in training.
- Models can vary between runs. Repeat a run to separate that variation
  from sensitivity to order.

To add a pair, give it a neutral ID in both files, keep hints out of the
context and keep each category balanced. Then run `node --test`.

`score` and `dry-run` stop with an error if any answer key entry has an
unknown category, an `expected` value other than `x`, `y` or `tie`, or a
blank explanation. `prompt` never reads the key.
