import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// Look for translations that are well formed but may say the wrong thing.
// There are no word lists for the target languages. The checks compare the
// locales with each other and learn each locale's usual wording from its own
// catalog. Every hit is a question for someone who reads the language.

export const rules = {
  "missing-words": "Most words of the English have no usual counterpart in the translation.",
  "too-short": "The translation is far shorter than this message is in other languages.",
  "same-text": "Two messages on one screen differ in English but share one translation only here.",
  "untranslated": "The message is still in English although this locale translates its words elsewhere.",
  "button-name": "An instruction names a control differently from the control itself.",
  "wrong-letters": "A word contains letters from another script or language.",
  "brackets": "A quotation mark or bracket has no partner.",
};

// These find real errors but are wrong more often than right.
export const noisyRules = {
  "odd-wording": "Like missing-words, with weaker evidence.",
  "too-long": "The translation is far longer than this message is in other languages.",
  "repeated-word": "A word appears twice in a row.",
  "wrong-label": "A short label has the usual translation of an unrelated label.",
  "shared-text": "Two messages on one screen share one translation in a few locales.",
  "english-words": "Three or more English words in a row were left inside the translation.",
};

const commonWords = new Set(("a an the of to in on at by for from with as is are was were be been being it its " +
  "this that these those and or but if so than then there here you your yours we our us they them their he she " +
  "his her i me my who whom which what when where how why do does did done has have had can could will would may " +
  "might must should shall not no nor don t s re ve ll d m into out up down over under about also just only each " +
  "any all some more most other one own same such very too").split(" "));
const word = /[\p{L}\p{M}\u200c\u200d]+/gu;
const unspaced = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}\p{sc=Laoo}\p{sc=Mymr}]/u;

const plain = (text) => text.normalize("NFC").replace(/\{[^}]*\}/gu, " ");
const simplify = (text) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}{}%#+]+/gu, " ").trim();
const median = (values) => Float64Array.from(values).sort()[values.length >> 1];
const parentOf = (id) => id.slice(0, Math.max(0, id.lastIndexOf(".")));
const group = (keys, name) => {
  const groups = new Map();
  for (const key of keys) {
    const value = name(key);
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(key);
  }
  return groups;
};

function stem(value) {
  let text = value.replace(/['’]s$/u, "").replace(/['’]/gu, "");
  if (text.length > 4) text = text.replace(/ies$/u, "y").replace(/(?:ing|ed|es|s|e)$/u, "");
  return text.replace(/([^aeiou])\1$/u, "$1");
}

function contentWords(text) {
  const words = plain(text).toLowerCase().match(/[a-z]+(?:['’][a-z]+)?/gu) ?? [];
  return [...new Set(words.filter((item) => !commonWords.has(item)).map(stem).filter((item) => item.length > 1))];
}

export function readCatalogs(root) {
  return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map(({ name }) => name).sort()
    .filter((name) => existsSync(join(root, name, "manifest.json")))
    .map((name) => {
      const read = (file) => JSON.parse(readFileSync(join(root, name, file + ".json"), "utf8"));
      const manifest = read("manifest");
      const language = new Intl.Locale(manifest.source).language;
      const locales = Object.keys(manifest.locales)
        .filter((locale) => new Intl.Locale(locale).language !== language).sort();
      return {
        name,
        source: read(manifest.source),
        locales: Object.fromEntries(locales.map((locale) => [locale, read(locale)])),
      };
    });
}

// Put all catalogs in one list. Every check addresses a message by its number.
function collect(catalogs) {
  const messages = [];
  for (const { name, source } of catalogs) {
    for (const [id, en] of Object.entries(source)) {
      messages.push({ catalog: name, id, en, screen: name + " " + parentOf(id), words: contentWords(en) });
    }
  }
  const locales = [...new Set(catalogs.flatMap((catalog) => Object.keys(catalog.locales)))].sort();
  const texts = new Map(locales.map((locale) => [locale, catalogs.flatMap((catalog) =>
    Object.keys(catalog.source).map((id) => catalog.locales[locale]?.[id] ?? catalog.source[id]))]));
  // A missing message shows the English. It says nothing about the locale.
  const translated = new Map(locales.map((locale) => [locale, catalogs.flatMap((catalog) =>
    Object.keys(catalog.source).map((id) => Object.hasOwn(catalog.locales[locale] ?? {}, id)))]));
  // The first catalog with a given source may not have this translation.
  const firstFor = (own) => {
    const seen = new Set();
    return messages.map(({ en }, at) => {
      if (!own[at] || seen.has(en)) return false;
      seen.add(en);
      return true;
    });
  };
  // Complete locales all use the same examples.
  let complete;
  const first = new Map(locales.map((locale) => {
    const own = translated.get(locale);
    if (!own.every(Boolean)) return [locale, firstFor(own)];
    complete ??= firstFor(own);
    return [locale, complete];
  }));
  const once = (convert) => {
    const done = new Map();
    return (locale) => {
      if (!done.has(locale)) done.set(locale, texts.get(locale).map(convert));
      return done.get(locale);
    };
  };
  return { messages, locales, texts, translated, first, plainTexts: once(plain), simplified: once(simplify) };
}

// Number every word, word beginning and word ending in a locale. Languages
// written without spaces get short runs of characters instead.
function index(texts, own) {
  const ids = new Map();
  const words = new Map();
  const id = (text) => {
    let value = ids.get(text);
    if (value === undefined) ids.set(text, value = ids.size);
    return value;
  };
  const split = (item) => {
    const parts = [id(item)];
    if (unspaced.test(item)) {
      for (let size = 1; size <= 3; size++) {
        for (let at = 0; at + size <= item.length; at++) parts.push(id(item.slice(at, at + size)));
      }
      return parts;
    }
    for (const size of [3, 5, 7]) if (size < item.length) parts.push(id(item.slice(0, size) + "*"));
    if (item.length > 5) parts.push(id("*" + item.slice(-5)));
    return parts;
  };
  const last = [];
  const features = texts.map((text, at) => {
    const found = [];
    if (!own[at]) return found;
    for (const item of text.toLowerCase().match(word) ?? []) {
      let parts = words.get(item);
      if (!parts) words.set(item, parts = split(item));
      for (const part of parts) {
        if (last[part] === at) continue;
        last[part] = at;
        found.push(part);
      }
    }
    return found;
  });
  return { features, size: ids.size };
}

// Learn which parts of a locale's words go with each English word. A part
// counts when it is several times more common beside that English word than
// elsewhere. Then ask, for each message, whether the words found and not found
// fit a translation of this English better than an unrelated text.
function learn({ messages, locales, plainTexts, translated, first }) {
  const uses = new Map();
  messages.forEach(({ words }, at) => {
    for (const item of words) {
      if (!uses.has(item)) uses.set(item, []);
      uses.get(item).push(at);
    }
  });
  const known = [...uses].filter(([, all]) => all.length >= 8)
    .map(([name, all]) => ({ name, all, reliable: new Map(), absent: new Map() }));
  const wordsAt = messages.map(() => []);
  known.forEach(({ all }, number) => {
    for (const at of all) wordsAt[at].push(number);
  });
  const learned = locales.map((locale) => {
    const own = translated.get(locale);
    const sample = first.get(locale);
    const total = sample.filter(Boolean).length;
    const { features, size } = index(plainTexts(locale), own);
    const frequency = new Int32Array(size);
    features.forEach((parts, at) => {
      if (sample[at]) for (const part of parts) frequency[part]++;
    });
    const count = new Int32Array(size);
    const marks = new Int32Array(size).fill(-1);
    const rate = new Float32Array(known.length);
    const chance = new Float32Array(known.length);
    const missing = new Map();
    known.forEach((entry, number) => {
      const { all, reliable, absent } = entry;
      const unique = all.filter((at) => sample[at]);
      if (unique.length < 8) return;
      const touched = [];
      for (const at of unique) {
        for (const part of features[at]) if (count[part]++ === 0) touched.push(part);
      }
      const share = Math.min(0.6, Math.max(0.05, 5 * unique.length / total));
      let elsewhere = 1;
      for (const part of touched) {
        if (count[part] >= 2 && count[part] / frequency[part] >= share) {
          marks[part] = number;
          elsewhere += frequency[part] - count[part];
        }
        count[part] = 0;
      }
      const lacks = (at) => {
        for (const part of features[at]) if (marks[part] === number) return false;
        return true;
      };
      rate[number] = 1 - unique.filter(lacks).length / unique.length;
      chance[number] = Math.min(0.5, elsewhere / (total - unique.length));
      if (rate[number] < 0.6) return;
      for (const at of all) {
        if (!own[at]) continue;
        reliable.set(at, (reliable.get(at) ?? 0) + 1);
        if (!lacks(at)) continue;
        absent.set(at, (absent.get(at) ?? 0) + 1);
        if (!missing.has(at)) missing.set(at, new Set());
        missing.get(at).add(number);
      }
    });
    return { locale, rate, chance, missing };
  });
  return new Map(learned.map(({ locale, rate, chance, missing }) => [locale, new Map([...missing].map(([at, lost]) => {
    const result = { score: 0, known: 0, words: [] };
    for (const number of wordsAt[at]) {
      if (rate[number] < 0.6) continue;
      const { name, absent, reliable } = known[number];
      // A word that many locales leave out says little about any one of them.
      const others = ((absent.get(at) ?? 0) - lost.has(number)) / reliable.get(at);
      const expected = Math.min(0.99, rate[number], 0.99 - others);
      if (expected <= chance[number]) continue;
      result.known++;
      if (lost.has(number)) {
        const weight = Math.log((1 - chance[number]) / (1 - expected));
        result.score += weight;
        result.words.push({ name, weight });
      } else {
        result.score -= Math.log(expected / chance[number]);
      }
    }
    return [at, result];
  }))]));
}

function missingWords(missing, add) {
  for (const [locale, results] of missing) {
    for (const [at, { score, known, words }] of results) {
      const clear = score > 10 || known >= 5 && score > 7;
      if (clear || score > 6) add(clear ? "missing-words" : "odd-wording", locale, at, "nothing for " + words.map(({ name }) => name).join(", "), score);
    }
  }
}

// Compare each length with the usual length for this locale and for this message.
function unusualLength({ messages, locales, texts, translated, plainTexts }, add) {
  const sentences = (text) => text.split(/[.!?。！？।॥؟۔։။](?:["'”»」』)]*)(?:\s|$)|[。！？]/u).filter((part) => /\p{L}/u.test(part)).length;
  const lengths = messages.map(({ en }) => plain(en).trim().length);
  // One character carries more in these languages, so length says less.
  const dense = new Set(locales.filter((locale) => /^(?:ja|ko|lo|my|th|zh)(?:-|$)/u.test(locale)));
  const bucket = (length) => [12, 25, 50, 100, 200].findLastIndex((limit) => length >= limit);
  const ratios = locales.map((locale) => {
    const own = translated.get(locale);
    const raw = plainTexts(locale).map((text, at) => Math.log((text.trim().length + 1) / (lengths[at] + 1)));
    const present = [...raw.keys()].filter((at) => own[at]);
    const usual = new Map([...group(present, (at) => bucket(lengths[at]))]
      .map(([name, keys]) => [name, median(keys.map((at) => raw[at]))]));
    return raw.map((ratio, at) => own[at] ? ratio - usual.get(bucket(lengths[at])) : undefined);
  });
  messages.forEach(({ en }, at) => {
    if (lengths[at] < 25) return;
    const present = ratios.map((list) => list[at]).filter(Number.isFinite);
    if (!present.length) return;
    const usual = median(present);
    locales.forEach((locale, number) => {
      if (ratios[number][at] === undefined) return;
      const ratio = ratios[number][at] - usual;
      const text = texts.get(locale)[at];
      const lost = !dense.has(locale) && ratio < -0.4 && sentences(text) < sentences(en);
      const short = ratio < (lengths[at] < 60 || dense.has(locale) ? -0.95 : -0.6);
      const long = !dense.has(locale) && ratio > (lengths[at] < 60 ? 0.8 : 0.6);
      if (!short && !long && !lost) return;
      add(long ? "too-long" : "too-short", locale, at, Math.round(100 * Math.exp(ratio)) + "% of the usual length" +
        (lost ? ", with fewer sentences" : ""), Math.abs(ratio) * 10);
    });
  });
}

// Languages merge words in their own ways. A merge that no other locale makes
// is more likely to be a slip than a coincidence of vocabulary.
function sameText({ messages, locales, simplified }, missing, add) {
  // A Drop is a post, so a locale may use one word for both.
  const english = messages.map(({ en }) => simplify(en).replace(/\bpost(s?)\b/gu, "drop$1"));
  const pairName = (left, right) => [english[left], english[right]].sort().join("|");
  const merges = new Map();
  const pairs = [];
  const screens = [...group(messages.keys(), (at) => messages[at].screen).values()];
  for (const locale of locales) {
    const local = simplified(locale);
    for (const screen of screens) {
      for (const list of group(screen, (at) => local[at]).values()) {
        list.forEach((left, at) => {
          for (const right of list.slice(at + 1)) {
            if (english[left] === english[right]) continue;
            pairs.push([locale, left, right]);
            merges.set(pairName(left, right), 0);
          }
        });
      }
    }
  }
  // Count the locales that use one translation for both texts on any screen.
  for (const locale of locales) {
    const uses = new Map([...group(messages.keys(), (at) => english[at])]
      .map(([text, list]) => [text, new Set(list.map((at) => simplified(locale)[at]))]));
    for (const [name, count] of merges) {
      const [left, right] = name.split("|").map((text) => uses.get(text));
      if ([...left].some((text) => right.has(text))) merges.set(name, count + 1);
    }
  }
  const lost = (locale, at, other) => (missing.get(locale).get(at)?.words ?? [])
    .some(({ name, weight }) => weight > 2 && !messages[other].words.includes(name));
  for (const [locale, left, right] of pairs) {
    const count = merges.get(pairName(left, right));
    if (count > 4) continue;
    const [one, two] = [messages[left], messages[right]];
    const changed = oneWordChanged(english[left], english[right]);
    const clear = count === 1 && (changed || lost(locale, left, right) || lost(locale, right, left) ||
      (one.words.length && two.words.length && !one.words.some((item) => two.words.includes(item))));
    if (!clear && (count === 1 || !changed && one.words.some((item) => two.words.includes(item)))) continue;
    // Point at the message whose words are missing, or else at the first one.
    const [at, other] = lost(locale, right, left) && !lost(locale, left, right) ? [right, left] : [left, right];
    add(clear ? "same-text" : "shared-text", locale, at, "same as " + messages[other].id + " " + JSON.stringify(messages[other].en), 5 - count, messages[other].id);
  }
}

// "Close" beside "Closing" is a state that many languages do not mark, and
// singular beside plural is often one form.
function oneWordChanged(left, right) {
  const [one, two] = [left.split(" "), right.split(" ")];
  const changed = one.length === two.length ? one.flatMap((item, at) => item === two[at] ? [] : [[item, two[at]]]) : [];
  if (changed.length !== 1 || one.length < 2) return false;
  const [first, second] = changed[0];
  if (stem(first) !== stem(second)) return true;
  return /ing$/u.test(first) === /ing$/u.test(second) && first + "s" !== second && second + "s" !== first;
}

function wrongLabel({ messages, locales, simplified }, missing, add) {
  const english = messages.map(({ en }) => simplify(en));
  const merges = new Map();
  const found = [];
  for (const locale of locales) {
    const lacks = (at) => {
      const result = missing.get(locale).get(at);
      return result?.words.length === messages[at].words.length ? result.score : 0;
    };
    const local = simplified(locale);
    for (const [text, list] of group(messages.keys(), (at) => local[at])) {
      for (const at of list) {
        if (text === english[at] || lacks(at) < 3) continue;
        const other = list.find((item) => messages[item].words.length && !lacks(item) &&
          !messages[item].words.some((name) => messages[at].words.includes(name)));
        if (other === undefined) continue;
        const key = at + "|" + english[other];
        merges.set(key, (merges.get(key) ?? 0) + 1);
        found.push([locale, at, other, key, lacks(at)]);
      }
    }
  }
  for (const [locale, at, other, key, score] of found) {
    if (merges.get(key) === 1) add("wrong-label", locale, at, "usual text for " + JSON.stringify(messages[other].en), score);
  }
}

// An English word may be the accepted loanword in a locale. Count how often
// each locale keeps the word, and how many locales keep it in this message.
function untranslated({ messages, locales, texts, translated, first, plainTexts, simplified }, add) {
  const latin = (text) => new Set((text.match(/(?<![\p{L}\p{M}\d@#$./_-])[A-Za-z]{3,}(?![\p{L}\p{M}\d@/_]|[.-][A-Za-z\d])/gu) ?? [])
    .map((item) => item.toLowerCase()));
  const outsideQuotes = (text) => text.replace(/\([^)]*\)|（[^）]*）|"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»|‘[^’]*’|「[^」]*」|『[^』]*』|”[^”]*”|»[^«]*«/gu, " ");
  const english = messages.map(({ en }) => latin(plain(en)));
  const source = messages.map(({ en }) => simplify(en));
  const unchanged = source.map((text, at) => locales.filter((locale) => translated.get(locale)[at] && simplified(locale)[at] === text).length);
  const translators = messages.map((_, at) => locales.filter((locale) => translated.get(locale)[at]).length);
  // A name or a title is mostly capitals. A sentence is mostly small words.
  const sentence = messages.map(({ en }) => {
    const words = plain(en).match(/[A-Za-z]+/gu) ?? [];
    const small = words.filter((item) => /^[a-z]/u.test(item));
    return small.length >= 3 && small.length >= words.length / 2 && small.some((item) => commonWords.has(item));
  });
  const keptBy = messages.map(() => new Map());
  const totals = new Map();
  const rates = new Map();
  const kept = new Map();
  for (const locale of locales) {
    const sample = first.get(locale);
    if (!totals.has(sample)) {
      const total = new Map();
      english.forEach((words, at) => {
        if (sample[at]) for (const item of words) total.set(item, (total.get(item) ?? 0) + 1);
      });
      totals.set(sample, total);
    }
    const rate = new Map();
    kept.set(locale, plainTexts(locale).map((text, at) => {
      if (!translated.get(locale)[at] || !/[A-Za-z]{3}/u.test(text)) return [];
      const local = latin(text);
      const same = [...english[at]].filter((item) => local.has(item));
      for (const item of same) {
        keptBy[at].set(item, (keptBy[at].get(item) ?? 0) + 1);
        if (sample[at]) rate.set(item, (rate.get(item) ?? 0) + 1);
      }
      return same;
    }));
    rates.set(locale, rate);
  }
  for (const locale of locales) {
    const total = totals.get(first.get(locale));
    kept.get(locale).forEach((words, at) => {
      if (!words.length) return;
      const local = simplified(locale)[at];
      if (local === source[at] && sentence[at] && unchanged[at] <= Math.max(1, translators[at] * 0.03)) {
        add("untranslated", locale, at, "still English", local.split(" ").length);
        return;
      }
      const rate = (item) => ((rates.get(locale).get(item) ?? 1) - 1) / (total.get(item) - 1);
      const usual = words.filter((item) => total.get(item) >= 8 && rate(item) <= 0.1 && keptBy[at].get(item) / translators[at] <= 0.12);
      if (!usual.length) return;
      if (source[at] === local) {
        const known = words.filter((item) => !commonWords.has(item) && total.get(item) >= 8);
        const alone = known.every((item) => rate(item) <= 0.04 && keptBy[at].get(item) / translators[at] <= 0.06);
        if (alone && known.length) add("untranslated", locale, at, "still English", local.split(" ").length);
        return;
      }
      const run = englishRun(source[at], simplify(outsideQuotes(texts.get(locale)[at])), new Set(usual));
      if (run.length >= 3) add("english-words", locale, at, "left in English: " + run.join(" "), run.length);
    });
  }
}

function englishRun(source, text, usual) {
  const words = text.split(" ");
  let longest = [];
  words.forEach((_, from) => {
    for (let to = from + 1; to <= Math.min(words.length, from + 12); to++) {
      const run = words.slice(from, to);
      if (!/^[a-z]+$/u.test(run.at(-1)) || !(" " + source + " ").includes(" " + run.join(" ") + " ")) break;
      if (run.some((item) => usual.has(item)) && run.length > longest.length) longest = run;
    }
  });
  return longest;
}

// Find instructions such as "Choose Try again". Only count a label as a name
// when most locales repeat their own label inside the instruction.
function buttonName({ messages, locales, texts }, add) {
  const labels = new Map();
  messages.forEach(({ en }, at) => {
    const label = en.replace(/[.…]+$/u, "");
    if (!/^[A-Z][^{}\n#]{2,39}$/u.test(label) || !/[a-z]/u.test(label)) return;
    if (!labels.has(label)) labels.set(label, []);
    labels.get(label).push(at);
  });
  const action = /\b(?:choose|press|select|tap|click|use|open|turn on|turn off|try) [“"'‘]?(?=[A-Z])/gu;
  const mentions = [];
  messages.forEach(({ en }, at) => {
    const found = new Set();
    let end = 0;
    for (const match of en.replace(/(?<=^|[.!?:] )[A-Z]/gu, (letter) => letter.toLowerCase()).matchAll(action)) {
      if (match.index < end) continue;
      const rest = en.slice(match.index + match[0].length);
      let name = "";
      for (let size = 3; size <= Math.min(40, rest.length); size++) {
        if (!/[\p{L}\p{N}]/u.test(rest[size] ?? " ") && labels.has(rest.slice(0, size))) name = rest.slice(0, size);
      }
      if (name) end = match.index + match[0].length + name.length;
      // "Open Data" and "Select Token to burn" are titles, not instructions.
      const title = match.index === 0 && (!name.includes(" ") || en.length < match[0].length + name.length + 5);
      if (name && !title && !found.has(name)) mentions.push([at, name]);
      found.add(name);
    }
  });
  const lower = (text, locale) => text.normalize("NFC").toLocaleLowerCase(locale).replace(/[.…。]+$/u, "");
  for (const [at, name] of mentions) {
    const keys = labels.get(name);
    const different = locales.filter((locale) => {
      const text = lower(texts.get(locale)[at], locale);
      return !keys.some((key) => text.includes(lower(texts.get(locale)[key], locale)));
    });
    if (different.length > locales.length * 0.15) continue;
    for (const locale of different) {
      const list = [...new Set(keys.map((key) => texts.get(locale)[key]))];
      if (list.includes(name)) continue;
      const words = lower(texts.get(locale)[at], locale).match(word) ?? [];
      // Ignore endings, so an inflected label still counts as the same name.
      const same = list.some((label) => (lower(label, locale).match(word) ?? [])
        .every((item) => words.some((other) => other.startsWith(item.slice(0, Math.max(3, Math.ceil(item.length * 0.6)))))));
      if (!same) add("button-name", locale, at, JSON.stringify(name) + " is labelled " + list.slice(0, 3).map((text) => JSON.stringify(text)).join(" or "), 5);
    }
  }
}

const scriptsOf = { Jpan: ["Hira", "Kana", "Hani"], Kore: ["Hang", "Hani"], Hans: ["Hani"], Hant: ["Hani"] };
// Latin letters that look like Cyrillic or Greek ones.
const lookalike = /^[AaBCcEeHIiJjKkMOoPpSsTXxyËëÏï]+$/u;
// Forms used only in Simplified Chinese. Characters shared by both are left out.
const simplifiedOnly = /[为会业东两严买乱争产亲亿仅仓众优伤伪体兴养农决况减击则刚删剂剧劝办务动励劳区医华协卖卫厂厅历压县参么们这个来对时说话请设误认证书钱链数据项线经过还进远运选择开关问题间单双发变现应该让给网页图标签创术馆类组织级终结绝统续维绿红纪约细绍换损拥护报势态总愿忆怀战户扩扫扬执听员号叶吓吗呕响团园围国圆场坏块坚坛坝坟坠垄壮声处备复够头夹夺奋奖妆妇妈娱孙学宁宝实宠审宪宽宾寻导寿将尔尘尝层属岁岛币帅师帐帮带广庆库庙废异弃张弥弯弹归当录彻径忧忾怜恋恶恼悦悬惊惧惨惯愤慑懒戏戴扑扰抚抛抢担拟拢拣拦拨挡挣挤挥捞捡掷揽搁搂搅摄摆摇摊撑敌斋断旧显晋晒晓晕暂机杀杂权条杨极构枪柜树样桥梦检楼毁毕毙气汇汉汤沟没泪泽洁洒测济浊浓涂涛润涨渐渔湾湿滞满滤滥灭灯灵灾炉点炼烂烦烧热爱爷牵犹独狭狮猎猪猫献玛环电畅疗疮疯痒监盖盘睁矫码础确离种积称稳穷窃竞笔笼筑筛简粮紧纠纯纲纳纵纷纸纹纺纽练绑绒绕绘络绣继绩绪绳绵综缓编缘缝缩缴罗罚罢职联聪肃肠肤肿胀胁胜胶脉脏脑脚脱脸腾舰艰艺节芦苏苹茧荐荡荣药莲获萝营萧萨葱蒋蓝虏虑虚虽虾蚀蚂蛮蜡补袜袭装裤见观规视览觉触誉计订讨训议记讲许论讼讽访诀评识诉诊词译试诗诚诞询详语诱诵诺读课谁调谅谈谊谋谎谓谜谢谣谦谨谱贝负贡财责贤败账货质贩贪贫购贯贱贴贵贷贸费贺贼资赌赏赔赖赚赛赞赠赢赵赶趋跃践踪车轨转轮软轰轻载较辅辆辈辉输辑辖达迁迈迟适递逻遗邮邻郑释鉴针钉钓钟钢钥钩铁铃铅铜银铺锁锋错锡锦键锻镇镜长门闪闭闯闲闷闹闻阅队阳阴阵阶际陆陈险随隐隶难雾静韩顶顷顺须顽顾顿预领频颗颜额风飞饥饭饮饰饱饼驱驳驶驻驾验骂骄骑骗骚骤鱼鲁鲜鸟鸡鸣鸭鹅鹰麦黄齐齿龄龙龟]/u;

function wrongLetters({ messages, locales, plainTexts }, add) {
  const vocabulary = new Map();
  const letters = new Map();
  for (const locale of locales) {
    const words = new Map();
    const use = new Map();
    for (const item of plainTexts(locale).join("\n").match(word) ?? []) words.set(item, (words.get(item) ?? 0) + 1);
    for (const [item, count] of words) for (const letter of item) use.set(letter, (use.get(letter) ?? 0) + count);
    vocabulary.set(locale, words);
    letters.set(locale, use);
  }
  for (const locale of locales) {
    const script = new Intl.Locale(locale).maximize().script;
    const own = [...(scriptsOf[script] ?? [script]), "Latn", "Zyyy", "Zinh"].map((name) => "\\p{sc=" + name + "}").join("");
    const foreign = new RegExp("[^" + own + "]", "u");
    const problem = (item) => {
      if (foreign.test(item)) return " has letters from another script";
      const latin = item.match(/\p{sc=Latn}+/gu)?.join("") ?? "";
      if (["Cyrl", "Grek"].includes(script) && latin && latin.length < item.length - latin.length && lookalike.test(latin)) {
        return " mixes in the Latin " + latin;
      }
      if (script === "Hant" && simplifiedOnly.test(item)) return " has the Simplified form " + item.match(simplifiedOnly)[0];
      if (item.length < 4 || unspaced.test(item)) return "";
      const rare = [...item].find((letter) => letters.get(locale).get(letter) <= 3);
      const home = rare && locales.find((other) => other !== locale && vocabulary.get(other).get(item) >= 2 && letters.get(other).get(rare) > 100);
      return home ? " is spelled as in " + home : "";
    };
    const problems = new Map([...vocabulary.get(locale).keys()].map((item) => [item, problem(item)]).filter(([, why]) => why));
    if (!problems.size) continue;
    plainTexts(locale).forEach((text, at) => {
      const { en } = messages[at];
      const item = text.match(word)?.find((name) => {
        if (!problems.has(name) || en.includes(name)) return false;
        // "10 MBдан" is a Latin unit with a local ending.
        const latin = name.match(/^[A-Za-z]+(?=\P{sc=Latn})/u)?.[0];
        return !latin || !new RegExp("(?<![A-Za-z])" + latin + "(?![A-Za-z])", "u").test(en);
      });
      if (item) add("wrong-letters", locale, at, JSON.stringify(item) + problems.get(item), 5);
    });
  }
}

// Many languages double a word on purpose. Ignore pairs used in multiple messages and
// any message that makes several languages double a word.
function repeatedWord({ messages, locales, texts }, add) {
  const pair = /(?<![\p{L}\p{M}\p{N}'’-])([\p{L}\p{M}]{4,}) \1(?![\p{L}\p{M}\p{N}'’-])/giu;
  const found = locales.flatMap((locale) => texts.get(locale).flatMap((text, at) => {
    if (messages[at].en.search(pair) >= 0) return [];
    const matches = text.replace(/\{[^}]*\}/gu, "#").matchAll(pair);
    const items = new Set(Array.from(matches, ([, item]) => item.toLowerCase()));
    return [...items].map((item) => ({ locale, at, item }));
  }));
  const words = group(found, ({ locale, item }) => locale + " " + item);
  const places = group(found, ({ at }) => at);
  for (const hit of found) {
    const once = words.get(hit.locale + " " + hit.item).length === 1;
    if (once && places.get(hit.at).every(({ locale }) => locale === hit.locale)) add("repeated-word", hit.locale, hit.at, JSON.stringify(hit.item) + " twice", 5);
  }
}

function brackets({ messages, locales, texts }, add) {
  const count = (text, mark) => text.split(mark).length - 1;
  // Legal references such as "point c)" have no opening bracket.
  const clean = (text) => text.replace(/(?<=\s)[\p{L}\p{N}]\)/gu, "");
  const uneven = (text, [open, close]) => count(text, open) !== count(text, close);
  const pairs = [["(", ")"], ["[", "]"], ["「", "」"], ["『", "』"], ["（", "）"]];
  for (const locale of locales) {
    texts.get(locale).forEach((text, at) => {
      if (!/[()[\]「」『』（）«»“”„"]/u.test(text)) return;
      const { en } = messages[at];
      const round = pairs.find((pair) => uneven(text, pair) && uneven(clean(text), pair) && !uneven(en, pair));
      const straight = count(text, '"') % 2 && !(count(en, '"') % 2);
      const curly = (text.match(/[“”„«»]/gu) ?? []).length % 2 && !((en.match(/[“”„«»]/gu) ?? []).length % 2);
      if (round || straight || curly) add("brackets", locale, at, "unpaired " + (round ? round.join("") : straight ? '"' : text.match(/[“”„«»]/u)[0]), 5);
    });
  }
}

export function lint(catalogs, options = {}) {
  const names = options.rules ?? (options.all ? Object.keys({ ...rules, ...noisyRules }) : Object.keys(rules));
  for (const name of names) assert.ok(Object.hasOwn({ ...rules, ...noisyRules }, name), "Unknown rule " + name);
  const wants = (...list) => list.some((name) => names.includes(name));
  const data = collect(catalogs);
  const hits = [];
  const add = (rule, locale, at, why, score, other) => {
    if (!names.includes(rule)) return;
    const { catalog, id, en } = data.messages[at];
    // The validator reports missing messages.
    if (!data.translated.get(locale)[at]) return;
    hits.push({ rule, locale, catalog, id, en, current: data.texts.get(locale)[at], why, score: Math.round(score * 10) / 10, other });
  };
  if (wants("missing-words", "odd-wording", "same-text", "shared-text", "wrong-label")) {
    const missing = learn(data);
    missingWords(missing, add);
    if (wants("same-text", "shared-text")) sameText(data, missing, add);
    if (wants("wrong-label")) wrongLabel(data, missing, add);
  }
  if (wants("too-short", "too-long")) unusualLength(data, add);
  if (wants("untranslated", "english-words")) untranslated(data, add);
  if (wants("button-name")) buttonName(data, add);
  if (wants("wrong-letters")) wrongLetters(data, add);
  if (wants("repeated-word")) repeatedWord(data, add);
  if (wants("brackets")) brackets(data, add);
  const order = Object.keys({ ...rules, ...noisyRules });
  const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;
  return hits.sort((left, right) => order.indexOf(left.rule) - order.indexOf(right.rule) || right.score - left.score ||
    compare(left.locale, right.locale) || compare(left.catalog, right.catalog) || compare(left.id, right.id) || compare(left.why, right.why));
}

const help = `Usage: node tools/lint.mjs [options]

List translations that may say the wrong thing. Nothing is changed.

  --locale ja-JP       only this locale (repeat or separate with commas)
  --catalog sitewide   only this catalog
  --rule same-text     only this rule
  --prefix waves.      only IDs that start with this text
  --all                include rules that are wrong more often than right
  --json               print JSON
  --strict             exit with status 1 when anything is found, as after an error
  --root path          read another catalogs directory
`;

function main() {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(["locale", "catalog", "rule", "prefix"].map((name) => [name, { type: "string", multiple: true }])),
      ...Object.fromEntries(["all", "json", "strict", "help"].map((name) => [name, { type: "boolean" }])),
      root: { type: "string" },
    },
  });
  // An unset shell variable must not look like a clean result.
  const list = (name) => {
    const items = values[name]?.flatMap((value) => value.split(",")).filter(Boolean);
    assert.ok(!items || items.length, "Empty --" + name);
    return items;
  };
  const describe = ([name, text]) => "  " + name.padEnd(16) + text;
  if (values.help) {
    console.log([help + "\nRules:", ...Object.entries(rules).map(describe), "\nWith --all:", ...Object.entries(noisyRules).map(describe)].join("\n"));
    return;
  }
  const catalogs = readCatalogs(values.root ? resolve(values.root) : fileURLToPath(new URL("../catalogs/", import.meta.url)));
  const locales = list("locale");
  const chosen = list("catalog");
  const prefixes = list("prefix");
  for (const name of chosen ?? []) assert.ok(catalogs.some((catalog) => catalog.name === name), "Unknown catalog " + name);
  for (const name of locales ?? []) assert.ok(catalogs.some((catalog) => Object.hasOwn(catalog.locales, name)), "Unknown or English locale " + name);
  for (const prefix of prefixes ?? []) {
    assert.ok(catalogs.some(({ source }) => Object.keys(source).some((id) => id.startsWith(prefix))), "No ID starts with " + prefix);
  }
  // Filter after the checks. They need every locale to know what is usual.
  const hits = lint(catalogs, { all: values.all, rules: list("rule") }).filter((hit) =>
    (!locales || locales.includes(hit.locale)) && (!chosen || chosen.includes(hit.catalog)) &&
    (!prefixes || prefixes.some((prefix) => hit.id.startsWith(prefix) || hit.other?.startsWith(prefix))));
  if (values.json) {
    console.log(JSON.stringify(hits, null, 2));
  } else {
    for (const { rule, locale, catalog, id, en, current, why } of hits) {
      console.log([rule + "  " + locale + "  " + catalog + "  " + id, "  " + why, "  en: " + JSON.stringify(en), "  is: " + JSON.stringify(current), ""].join("\n"));
    }
    console.log(hits.length + " to check. A hit is a question, not proof of an error.");
  }
  if (values.strict && hits.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
