import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const catalogs = ["header-search", "artwork-share", "page-share", "sitewide"];

export function catalogRoot(catalog) {
  assert.ok(catalogs.includes(catalog), "Unknown catalog " + catalog);
  return new URL("../catalogs/" + catalog + "/", import.meta.url);
}

export function revision(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function parameterText(value) {
  return value.replaceAll("Safe{Wallet}", "");
}

export function tokens(value) {
  return [...parameterText(value).matchAll(/\{[A-Za-z][A-Za-z0-9_]*\}/g)].map(([v]) => v).sort();
}

export const productNames = /(?<![A-Za-z])(?:Wave|Drop|TDH|NFT|NIC|REP|ETH|WETH|The Memes|Meme Lab|NextGen|ReMemes|6529 Stream|6529 AI|6529 Gradient|Network Nerd)(?=s?(?:[^A-Za-z]|$))/gu;

// A translation may reorder payments or put the symbol before the amount.
// Compare complete pairs, including duplicates and named amounts.
const paymentAmount = /(?:(?<![0-9])[0-9]+(?:[.,][0-9]+)*|\{[A-Za-z][A-Za-z0-9_]*\})/u.source;
const currency = /(?<![A-Za-z])(W?ETH)(?![A-Za-z])/u.source;
const payment = new RegExp("(" + paymentAmount + ")\\s*" + currency + "|" + currency + "\\s*(" + paymentAmount + ")", "gu");

function assetAmounts(text) {
  const pairs = [];
  for (const [, before, suffix, prefix, after] of text.matchAll(payment)) {
    // Preserve digit groups while accepting both decimal punctuation conventions.
    pairs.push((prefix ?? suffix) + ":" + (before ?? after).replaceAll(",", "."));
  }
  return pairs.sort();
}

// Some locales name a product term in their own words. Brazilian Portuguese
// calls a post a postagem, to drop is postar, and Drop stays for the release
// of a Meme Card.
const localizedProductNames = {
  "pt-BR": { Drop: /(?<![A-Za-z])(?:Drops?|[Pp]ostage(?:m|ns)|[Pp]ostar)(?![A-Za-z])/gu },
};

function productTermCount(value, term, locale) {
  const localized = localizedProductNames[locale]?.[term];
  return localized ? (value.match(localized) ?? []).length : value.split(term).length - 1;
}

function checkSitewide(source, value, where, locale) {
  const numbers = (text) => (text.match(/[0-9]+/gu) ?? []).sort();
  assert.deepEqual(numbers(value), numbers(source), "Number mismatch " + where);
  // ETH must not be satisfied by the last three characters of WETH.
  const assets = (s) => (s.match(/(?<![A-Za-z])W?ETH(?![A-Za-z])/gu) ?? []).sort();
  const units = assets(source);
  if (units.length) assert.deepEqual(assets(value), units, "Asset mismatch " + where);
  if (units.length || source.includes("%")) {
    // Keep each decimal intact even when translations reorder several amounts.
    for (const amount of new Set(source.match(/[0-9]+\.[0-9]+/gu))) {
      const pattern = new RegExp("(?<![0-9])" + amount.replace(".", "[.,]") + "(?![0-9])", "gu");
      assert.equal((value.match(pattern) ?? []).length, (source.match(pattern) ?? []).length,
        "Decimal mismatch " + where);
    }
  }
  for (const marker of ["\n", "**", "@{"]) {
    assert.equal(value.split(marker).length, source.split(marker).length, "Missing or added " + JSON.stringify(marker) + " in " + where);
  }
  if (units.length) {
    const expected = assetAmounts(source);
    if (expected.length) assert.deepEqual(assetAmounts(value), expected, "Amount and asset mismatch " + where);
  }
  // In file pickers "Drop" is a verb, not the name of a post.
  const text = source.replace(/^Drop (?=files here$|a CSV file here, or choose a file$)/u, "");
  for (const term of new Set(text.match(productNames))) {
    assert.ok(productTermCount(value, term, locale) >= source.split(term).length - 1, "Missing " + term + " in " + where);
  }
  assert.equal(value.replaceAll("％", "%").split("%").length, source.split("%").length, "Percent mismatch " + where);
  assert.equal(value.split("Safe{Wallet}").length, source.split("Safe{Wallet}").length, "Safe{Wallet} mismatch " + where);
  assert.equal(value.split("6529.io").length, source.split("6529.io").length, "Product domain mismatch " + where);
  assert.doesNotMatch(value, /https?:|javascript:|www\.|\]\(|\x60|[\u200b\u200e\u200f\u2060\ufeff]/iu, where);
}

function checkSitewideExamples(source, entries, locale) {
  const literals = {
    "displayTimeZone.search.empty": ["Europe/Lisbon"],
    "identityMove.nftDelegation.arrived": ["nftdelegation.com"],
    "memes.submission.signing.metamask": ["MetaMask"],
    "memes.submission.signing.rabby": ["Rabby"],
    "memes.submission.signing.rabbyDescription": ["Unknown Signature Type"],
    "memes.submission.signing.review": ["Submit a Meme Card to The Memes"],
    "tools.botGrant.walletDevice": ["this device", "your posts"],
    "tools.botGrant.walletShows": ["6529 Device Grant"],
    "network.tdhConsolidation.rules.effects.body": ["Genesis/Nakamoto", "Gradient", "CIC", "00:00 UTC"],
  };
  for (const [key, terms] of Object.entries(literals)) {
    if (!Object.hasOwn(source, key)) continue;
    for (const term of terms) {
      assert.equal((entries[key] ?? source[key]).split(term).length, source[key].split(term).length,
        "Changed " + term + " in " + locale + " " + key);
    }
  }
  for (const name of ["floorPrice", "highestOffer", "marketCap"]) {
    const key = "theMemes.card.metric." + name;
    const missing = key + "Unavailable";
    if (!Object.hasOwn(source, key) || !Object.hasOwn(source, missing)) continue;
    const [before, after] = (entries[key] ?? source[key]).split("{value}");
    const label = entries[missing] ?? source[missing];
    assert.ok(label.startsWith(before) && label.endsWith(after) && label.length > before.length + after.length,
      "Missing metric label or unavailable value in " + locale + " " + missing);
  }
}

function checkFileKindLabels(source, entries, locale) {
  const labels = new Map();
  for (const id of Object.keys(source)) {
    if (!id.startsWith("linkPreview.file.kind.")) continue;
    const label = (entries[id] ?? source[id]).normalize().toLocaleLowerCase(locale);
    assert.ok(!labels.has(label), "Duplicate file kind " + locale + " " + id + " and " + labels.get(label));
    labels.set(label, id);
  }
}

function checkWaveControls(source, entries, locale) {
  const names = {
    "waves.linkPreview.tiktok.openOnTikTok": ["waves.linkPreview.tiktok.openOnTikTokLabel"],
    "waves.linkPreview.artBlocks.openOnArtBlocks": ["waves.linkPreview.artBlocks.openTokenLabel"],
    "waves.linkPreview.artBlocks.viewLive": ["waves.linkPreview.artBlocks.viewLiveRenderLabel"],
    "waves.artSubmission.upload.change": ["waves.artSubmission.upload.changeFileLabel"],
    "waves.composition.curatedSubmission.submitToCuration": ["waves.composition.curatedSubmission.submittingToCuration"],
    "common.save": ["waves.streamControls.rep.saveAccessibleLabel", "waves.streamControls.rep.savingAccessibleLabel"],
    "common.copy": ["waves.discoveryScore.results.copyMarkdownAccessibleLabel"],
    "waves.discoveryScore.results.screenshotButton": ["waves.discoveryScore.results.downloadScreenshotAccessibleLabel"],
    "waves.resultsPanel.leaderboard.filters": ["waves.resultsPanel.leaderboard.toggleFilters"],
    "waves.resultsPanel.leaderboard.minPlaceholder": ["waves.resultsPanel.leaderboard.minimumEthLabel"],
    "waves.resultsPanel.leaderboard.maxPlaceholder": ["waves.resultsPanel.leaderboard.maximumEthLabel"],
    "waves.dropControls.dropActions.boost": ["waves.dropControls.dropActions.boostLabel"],
    "waves.dropControls.dropActions.removeBoost": ["waves.dropControls.dropActions.removeBoostLabel"],
  };
  const text = (key) => (entries[key] ?? source[key]).normalize("NFC").toLocaleLowerCase(locale);
  for (const [label, controls] of Object.entries(names)) {
    if (!Object.hasOwn(source, label)) continue;
    for (const control of controls) {
      if (!Object.hasOwn(source, control)) continue;
      assert.ok(text(control).includes(text(label)), "Missing visible label for " + locale + " " + control);
    }
  }

  // The manual position picker parses comma-separated ranges using ASCII punctuation.
  const positions = "waves.creationSettings.winners.winningPositionsLabel";
  const example = "1-3, 5, 7-9";
  if (source[positions]?.includes(example)) {
    assert.ok((entries[positions] ?? source[positions]).includes(example), "Invalid position example for " + locale);
  }
}

// Assamese and Bangla share Beng. Hindi, Marathi and Nepali share Deva.
// A script check cannot tell languages apart within either group.
const indicScripts = new Set(["Beng", "Deva", "Gujr", "Guru", "Knda", "Mlym", "Orya", "Sinh", "Taml", "Telu"]);
const indicWords = /[[\u0900-\u0dff\u200c\u200d]&&[\p{Letter}\p{Mark}\p{Join_Control}]]+/gv;
const pickerNames = new Set([
  "অসমীয়া", "বাংলা", "ગુજરાતી", "हिन्दी", "हिंदी", "ಕನ್ನಡ", "മലയാളം",
  "मराठी", "नेपाली", "ଓଡ଼ିଆ", "ਪੰਜਾਬੀ", "සිංහල", "தமிழ்", "తెలుగు",
].map(name => name.normalize("NFC")));

function checkIndicScript(source, value, expected, where) {
  let matching = 0;
  let other = 0;
  // Count only letters in the ten South Asian blocks from Devanagari
  // through Sinhala. Shared punctuation, numbers and Latin product names
  // must not outweigh the words that a translator wrote.
  for (const word of value.match(indicWords) ?? []) {
    if (pickerNames.has(word.normalize("NFC")) || source.includes(word)) continue;
    for (const char of word) {
      if (!/\p{Letter}/u.test(char)) continue;
      if (expected.test(char)) matching++;
      else other++;
    }
  }
  // Leave isolated initials and very short labels to a human reviewer.
  assert.ok(other < 3 || other <= matching, "Unexpected dominant Indic script in " + where);
}

export function checkStrings(source, locale, entries, inherit = false, catalog = "header-search") {
  assert.ok(catalogs.includes(catalog), "Unknown catalog " + catalog);
  assert.ok(entries && typeof entries === "object" && !Array.isArray(entries), locale);
  if (inherit && catalog !== "header-search") {
    assert.deepEqual(entries, source,
      `Inherited en-GB ${catalog} messages must match en-US. ` +
      "For UK-specific wording, change the en-GB status to draft in manifest.json.");
  }
  if (catalog === "sitewide") assert.ok(Object.keys(entries).length, "Empty " + locale);
  else if (!inherit) assert.deepEqual(Object.keys(entries).sort(), Object.keys(source).sort(), locale);
  const script = new Intl.Locale(locale).maximize().script;
  const expected = indicScripts.has(script) ? new RegExp("\\p{Script=" + script + "}", "u") : null;
  for (const [id, value] of Object.entries(entries)) {
    const where = locale + " " + id;
    assert.ok(Object.hasOwn(source, id), "Unknown key " + where);
    assert.equal(typeof value, "string", where);
    assert.notEqual(value.trim(), id, "Message ID shown in " + where);
    assert.ok(value.trim() && value.trim() === value, "Empty or padded " + where);
    const caption = catalog === "artwork-share" &&
      ["artworkShare.captionWithArtist", "artworkShare.captionWithoutArtist"].includes(id);
    if (expected) checkIndicScript(source[id], value, expected, where);
    if (catalog === "sitewide") checkSitewide(source[id], value, where, locale);
    assert.doesNotMatch(caption || catalog === "sitewide" ? value.replaceAll("\n", "") : value,
      /[<>\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u, where);
    assert.doesNotMatch(parameterText(value).replaceAll(/\{[A-Za-z][A-Za-z0-9_]*\}/g, ""), /[{}]/, where);
    assert.deepEqual(tokens(value), tokens(source[id]), "Placeholder mismatch " + where);
  }
  if (catalog === "sitewide") {
    checkFileKindLabels(source, entries, locale);
    checkWaveControls(source, entries, locale);
    checkSitewideExamples(source, entries, locale);
    const instructions = {
      "browserConnector.network.grantOff": ["chainIdentity.session.heading", "chainIdentity.session.disable"],
      "chainIdentity.error.REMOVE_NOT_SELF": ["chainIdentity.wallets.leave"],
      "collect.blend.intro": ["collect.strategy.buy"],
    };
    for (const [message, labels] of Object.entries(instructions)) {
      if (!Object.hasOwn(source, message)) continue;
      const instruction = entries[message] ?? source[message];
      for (const key of labels) {
        if (!Object.hasOwn(source, key)) continue;
        assert.ok(instruction.includes(entries[key] ?? source[key]),
          message + " must include " + locale + " " + key);
      }
    }
    const viewerLabels = new Set();
    for (const action of ["look", "pan"]) {
      for (const direction of ["Up", "Down", "Left", "Right"]) {
        const key = "profileCms.interactive." + action + direction;
        if (!Object.hasOwn(source, key)) continue;
        const label = (entries[key] ?? source[key]).normalize("NFC").toLocaleLowerCase(locale);
        assert.ok(!viewerLabels.has(label), "Ambiguous viewer action in " + locale + " " + key);
        viewerLabels.add(label);
      }
    }
    const accessibleNames = {
      "emma.review.share": ["emma.review.shareAsset"],
      "emma.review.saveOrShare": ["emma.review.saveOrShareAsset"],
      "media.saveOrShare": ["media.saveOrShareNamed", "nextgen.token.saveOrShareResolution", "waves.voteInsights.saveOrShareAllVoters"],
      "media.download": ["media.downloadFile", "saveToDevice.downloadNamed", "nextgen.token.downloadImage", "nextgen.token.downloadResolution"],
      "saveToDevice.share": ["saveToDevice.shareNamed", "saveToDevice.shareResolution", "saveToDevice.shareTokenImage", "saveToDevice.shareAllVoters"],
    };
    for (const [action, names] of Object.entries(accessibleNames)) {
      if (!Object.hasOwn(source, action)) continue;
      const label = entries[action] ?? source[action];
      for (const key of names) {
        if (!Object.hasOwn(source, key)) continue;
        const name = entries[key] ?? source[key];
        assert.ok(name.startsWith(label), "Missing visible label for " + locale + " " + key);
      }
    }
    return;
  }
  const merged = { ...source, ...entries };
  const lower = (s) => s.normalize("NFC").toLocaleLowerCase(locale);
  if (catalog === "page-share") return checkPageShare(merged, locale, lower);
  if (catalog === "artwork-share") return checkArtwork(merged, locale, lower);
  assert.ok(lower(merged["headerSearch.clear"]).includes(lower(merged["headerSearch.clearShort"])),
    "Visible Clear label missing from accessible name in " + locale);
}

function checkPageShare(merged, locale, lower) {
  const get = (key) => merged["headerShare." + key];
  assert.ok(lower(get("trigger.ariaLabel")).includes(lower(get("trigger.text"))),
    "Missing visible Share label in " + locale);
  assert.equal(lower(get("copy.ariaLabel")), lower(get("copy.default")), locale);
  assert.equal(new Set(["copy.default", "copy.copied", "copy.failed"].map(key => lower(get(key)))).size,
    3, "Ambiguous copy status in " + locale);
  assert.ok(get("connectionNotice.errorMessage").includes(get("connectionRefresh.action")),
    "Missing retry action in " + locale);
  for (const [a, b] of [
    ["shareModal.closeAriaLabel", "shareModal.backdropAriaLabel"],
    ["connectModal.closeAriaLabel", "connectModal.backdropAriaLabel"],
    ["connectModal.only", "connectModal.secure"],
    ["connectModal.as", "connectModal.asSecure"],
    ["menu.desktop", "menu.desktopClassic"],
    ["qr.browserAlt", "qr.secureAlt"],
  ]) {
    assert.notEqual(lower(get(a)), lower(get(b)), "Ambiguous " + a + " in " + locale);
  }
  assert.equal(get("menu.desktopClassic"), "Desktop Classic", locale);
  assert.equal(get("core.alt"), "6529 Desktop Classic", locale);
  assert.match(get("social.x"), /\bX\b/u, locale);
  assert.match(get("social.farcaster"), /\bFarcaster\b/u, locale);
  assert.match(get("connectModal.downloadAppsAriaLabel"), /6529/u, locale);
  for (const key of ["connectModal.mobileTitle", "qr.shareConnectionAlt"]) {
    assert.match(get(key), /6529 Mobile\b/u, locale + " " + key);
  }
  for (const key of ["connectModal.newDesktopTitle", "social.desktop"]) {
    assert.match(get(key), /6529 Desktop\b(?!\s+Classic)/u, locale + " " + key);
  }
  for (const key of ["connectModal.desktopTitle", "connectModal.desktopMinimumVersion", "core.open"]) {
    assert.match(get(key), /6529 Desktop Classic\b/u, locale + " " + key);
  }
  for (const key of ["menu.qrTarget", "qr.browserAlt", "qr.mobileAlt", "qr.shareConnectionAlt", "qr.secureAlt"]) {
    assert.match(get(key), /QR/u, locale + " " + key);
  }
}

function checkArtwork(merged, locale, lower) {
  const get = (key) => merged["artworkShare." + key];
  const names = ["copyCaption", "copyLink"].map((key) => lower(get(key)));
  for (const name of names) {
    assert.ok(name.includes(lower(get("copy"))), "Missing visible Copy label in " + locale);
  }
  assert.notEqual(names[0], names[1], "Ambiguous Copy buttons in " + locale);
  assert.notEqual(lower(get("copy")), lower(get("copied")), locale);
  assert.equal(get("captionWithoutArtist"), "{title}\n{collection}\n{url}", locale);
  const lines = get("captionWithArtist").split("\n");
  assert.equal(lines.length, 3, locale);
  assert.equal(lines[0], "{title}", locale);
  assert.match(lines[1], /^[^\n]*\{artist\}.* · \{collection\}$/u, locale);
  assert.equal(lines[2], "{url}", locale);
  assert.equal(get("imageDetails"), "PNG · {width} × {height}",
    locale + " artworkShare.imageDetails must match the exact PNG dimensions template");
  assert.equal(get("facebook"), "Facebook", locale);
  assert.equal(get("farcaster"), "Farcaster", locale);
  assert.match(get("x"), /\bX\b/u, locale);
  assert.match(get("instagramHelp"), /\bInstagram\b/u, locale);
  const landscape = new Intl.NumberFormat(locale, { numberingSystem: "latn" }).format(1.91) + ":1";
  const ratios = { portrait: "4:5", square: "1:1", story: "9:16", landscape };
  for (const [key, ratio] of Object.entries(ratios)) {
    const format = get("format." + key);
    assert.ok(format.endsWith(" · " + ratio), locale + " " + key + " must end with · " + ratio);
  }
}

export function reviewStatus(entry, sourceRevision, data) {
  if (entry.status !== "ai-reviewed") return entry.status;
  return entry.reviewRevision === revision([sourceRevision, data])
    ? "ai-reviewed"
    : "changed since review";
}

// A fixed slot preserves part of the app source. Only the consuming app
// can verify the digest and reinsert the original characters.
export function checkProtectedParts(source, bindings, locale, entries) {
  const slots = text => text.match(/\{fixed[0-9]+\}/gu) ?? [];
  if (locale === "en-US") {
    for (const [id, binding] of Object.entries(bindings)) {
      assert.ok(Object.hasOwn(source, id), "Unknown protected key " + id);
      assert.deepEqual(Object.keys(binding).sort(), ["ranges", "sha256"], id);
      assert.match(binding.sha256, /^[0-9a-f]{64}$/u, id);
      const { ranges } = binding;
      assert.ok(Array.isArray(ranges) && ranges.length > 0, id);
      let end = 0;
      for (const range of ranges) {
        assert.ok(Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger), id);
        assert.ok(range[0] >= end && range[1] > range[0], "Invalid protected range " + id);
        end = range[1];
      }
      assert.deepEqual(slots(source[id]), ranges.map((_, i) => "{fixed" + i + "}"), id);
    }
  }
  for (const [id, value] of Object.entries(entries)) {
    if (!Object.hasOwn(bindings, id) && !value.includes("{fixed")) continue;
    assert.ok(Object.hasOwn(bindings, id), "Missing protected ranges " + id);
    assert.deepEqual(slots(value), slots(source[id]), "Protected slot sequence " + locale + " " + id);
  }
}

export function checkInstructions(source, locale, data) {
  const label = id => data[id] ?? source[id];
  const context = id => locale + " " + id;
  const security = label("preferences.tabs.security");
  for (const id of ["e2ee.action.devices", "e2ee.devices.open"]) {
    assert.equal(label(id), security, context(id));
  }
  const recovery = "e2ee.backup.setup.done.body";
  for (const control of ["preferences.tabs.security", "e2ee.backup.action.restore"]) {
    assert.ok(label(recovery).includes(label(control)),
      "Missing recovery control " + context(control));
  }

  function checkCaption(message, index, control) {
    const caption = "{fixed" + index + "}" + label(control) + "{fixed" + (index + 1) + "}";
    assert.ok(label(message).includes(caption),
      "Incorrect control in " + context(message) + " " + control);
  }
  const guide = "desktopPage.guide.update";
  const issues = "desktopPage.knownIssues.body";
  ["desktopUpdate.download", "desktopUpdate.restart", "desktopUpdate.retry", "desktopUpdate.openPage"]
    .forEach((id, index) => {
      checkCaption(guide, index * 2, id);
      checkCaption(issues, 9 + index * 2, id);
    });
  ["desktop.appInfo.title", "desktop.update.checkNow", "desktop.update.settingCheck", "desktop.update.settingAuto"]
    .forEach((id, index) => checkCaption(guide, 8 + index * 2, id));
  checkCaption(issues, 2, "desktopWalletRequest.continueInBrowser");
}

export function checkSitewideCoverage(source, locale, entry, data) {
  if (locale === "en-GB") {
    assert.equal(entry.inherits, "en-US", "UK messages must explicitly inherit missing US entries");
    return;
  }
  assert.equal(entry.inherits, undefined, "Only UK English may inherit sitewide messages");
  for (const key of Object.keys(source)) {
    assert.ok(Object.hasOwn(data, key), "Missing sitewide translation " + locale + " " + key);
  }
}

export function checkCatalog(catalog = "header-search") {
  const root = catalogRoot(catalog);
  const read = (file) => readFileSync(new URL(file, root), "utf8").replaceAll("\r\n", "\n");
  const parse = (name) => JSON.parse(read(name));
  const context = parse("context.json");
  const meta = parse("manifest.json");
  const source = parse("en-US.json");
  assert.ok(Object.keys(source).length > 0);
  for (const [key, value] of Object.entries(source)) {
    if (catalog === "sitewide") {
      assert.match(key, /^[A-Za-z][A-Za-z0-9]*\..+$/u);
      assert.doesNotMatch(key, /^(?:artworkShare|headerSearch|headerShare|headerPageShare)\.|^saveToDevice\.(?:denied|failed|savedToDownloads|savedToGallery)$/u);
      continue;
    }
    assert.ok(key.startsWith(context.prefix) || context.additionalKeys?.includes(key), key);
    for (const token of tokens(value)) assert.ok(Object.hasOwn(context.parameters, token.slice(1,-1)), token);
    if (key.endsWith(".one") || key.endsWith(".other")) {
      const base = key.slice(0, key.lastIndexOf("."));
      assert.ok(Object.hasOwn(source, base + ".one") && Object.hasOwn(source, base + ".other"), base);
    }
  }
  for (const key of context.additionalKeys ?? []) assert.ok(Object.hasOwn(source, key), key);
  assert.equal(meta.source, "en-US");
  assert.equal(meta.locales["en-US"].status, "source");
  assert.equal(meta.sourceRevision, revision([source, context]), "Source or context changed. Refresh the translation review.");
  assert.deepEqual(readdirSync(root).sort(), ["context.json", "manifest.json", ...Object.keys(meta.locales).map(loc => loc + ".json")].sort());
  if (catalog === "sitewide") {
    assert.deepEqual(Object.keys(meta.locales).sort(), ["af-ZA", "ar", "as-IN", "az-Latn-AZ", "bg-BG", "bn-BD", "bs-Latn-BA", "ca-ES", "cs-CZ", "cy-GB", "da-DK", "de-DE", "el-GR", "en-GB", "en-US", "es-ES", "et-EE", "fa-IR", "fi-FI", "fil-PH", "fr-FR", "gl-ES", "gu-IN", "he-IL", "hi-IN", "hr-HR", "hu-HU", "hy-AM", "id-ID", "is-IS", "it-IT", "ja-JP", "jv-ID", "ka-GE", "kk-Cyrl-KZ", "kn-IN", "ko-KR", "ky-KG", "lo-LA", "lt-LT", "lv-LV", "mk-MK", "ml-IN", "mn-Cyrl-MN", "mr-IN", "ms-MY", "mt-MT", "my-MM", "nb-NO", "ne-NP", "nl-NL", "or-IN", "pa-Guru-IN", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "si-LK", "sk-SK", "sl-SI", "sq-AL", "sr-Cyrl-RS", "sv-SE", "sw-KE", "ta-IN", "te-IN", "th-TH", "tr-TR", "uk-UA", "ur-PK", "uz-Latn-UZ", "vi-VN", "zh-Hans", "zh-Hant", "zu-ZA"]);
  }
  const reviews = {};
  const counts = {};
  for (const [locale, entry] of Object.entries(meta.locales)) {
    assert.equal(Intl.getCanonicalLocales(locale)[0], locale);
    assert.ok(["source","inherited","draft","ai-reviewed","reviewed"].includes(entry.status), locale);
    if (entry.status === "source") assert.equal(locale, meta.source);
    if (entry.status === "inherited") assert.equal(locale, "en-GB");
    const file = locale + ".json";
    const data = parse(file);
    if (catalog === "sitewide") {
      checkSitewideCoverage(source, locale, entry, data);
      checkProtectedParts(source, context.protectedParts ?? {}, locale, data);
      checkInstructions(source, locale, data);
      const success = "theMemes.mint.transaction.success";
      assert.equal(data[success] ?? source[success], "SEIZED!", locale + " " + success);
    }
    // Canonical formatting makes duplicate keys and ambiguous escapes visible.
    assert.equal(read(file), JSON.stringify(data, null, 2) + "\n", "Use one entry per line with two spaces and no duplicate keys in " + file);
    checkStrings(source, locale, data, entry.status === "inherited", catalog);
    if (entry.status === "ai-reviewed") {
      assert.match(entry.reviewRevision, /^[a-f0-9]{64}$/u);
    }
    counts[locale] = Object.keys(data).length;
    reviews[locale] = reviewStatus(entry, meta.sourceRevision, data);
    if (entry.status === "reviewed") {
      assert.match(entry.review, /^https:\/\/github\.com\/6529-Collections\/6529-translate\/pull\/\d+$/);
      assert.equal(entry.reviewRevision, revision([meta.sourceRevision, data]));
    }
  }
  return { messages: Object.keys(source).length, locales: Object.keys(meta.locales).length, reviews, counts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const catalog of catalogs) console.log(catalog, checkCatalog(catalog));
}
