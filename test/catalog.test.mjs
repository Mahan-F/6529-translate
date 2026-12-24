import { test } from "node:test";
import assert from "node:assert/strict";
import { checkStrings, checkCatalog, checkInstructions, checkProtectedParts, checkSitewideCoverage, revision, reviewStatus } from "../tools/catalog.mjs";
import { makeBrief } from "../tools/brief.mjs";

const source = {
  "headerSearch.clear": "Clear search",
  "headerSearch.clearShort": "Clear",
  "headerSearch.a": "Search for {query} in {category}",
};

test("all declared translations match the source contract", () => {
  const search = checkCatalog();
  const artwork = checkCatalog("artwork-share");
  assert.equal(search.locales, 76);
  assert.deepEqual(Object.keys(artwork.reviews).sort(), Object.keys(search.reviews).sort());
  assert.equal(artwork.messages, 39);
  const brief = makeBrief("en-GB", "artwork-share");
  assert.equal(Object.keys(brief.current).length, artwork.messages);
  assert.equal(brief.context.prefix, "artworkShare.");
  assert.deepEqual(Object.keys(brief.source).filter(key => key.startsWith("saveToDevice.")).sort(), [
    "saveToDevice.denied", "saveToDevice.failed", "saveToDevice.savedToDownloads", "saveToDevice.savedToGallery",
  ]);
  assert.throws(() => makeBrief("en-US", "../header-search"));
  assert.throws(() => checkCatalog("unknown"));
});

test("placeholders may move and an English variant can inherit", () => {
  checkStrings(source, "en-GB", { "headerSearch.a": "{category} search for {query}" }, true);
  assert.throws(() => checkStrings(source, "en-GB", { "headerSearch.clear": "Reset search" }, true));
});

for (const value of ["", " ", "{query}", "{category} {query} {query}", "{category} {term}", "<b>{query}</b> {category}", "{query} {category} {"]) {
  test("reject invalid message " + JSON.stringify(value), () => {
    assert.throws(() => checkStrings(source, "pt-BR", { ...source, "headerSearch.a": value }));
  });
}

test("catch missing, extra and inconsistent accessible labels", () => {
  assert.throws(() => checkStrings(source, "fr-FR", {}));
  assert.throws(() => checkStrings(source, "fr-FR", { ...source, typo: "Extra" }));
  assert.throws(() => checkStrings(source, "de-DE", { ...source, "headerSearch.clearShort": "Löschen" }));
});

test("rejects text dominated by a different Indic script in each South Asian locale", () => {
  const sample = { "artworkFeedback.continue": "Continue" };
  const check = (locale, label) =>
    checkStrings(sample, locale, { "artworkFeedback.continue": label }, false, "sitewide");
  for (const [locale, label] of [
    ["as-IN", "আগবাঢ়ক"], ["bn-BD", "চালিয়ে যান"], ["gu-IN", "ચાલુ રાખો"],
    ["hi-IN", "जारी रखें"], ["kn-IN", "ಮುಂದುವರಿಸಿ"], ["ml-IN", "തുടരുക"],
    ["mr-IN", "सुरू ठेवा"], ["ne-NP", "जारी राख्नुहोस्"], ["or-IN", "ଜାରି ରଖନ୍ତୁ"],
    ["pa-Guru-IN", "ਜਾਰੀ ਰੱਖੋ"], ["si-LK", "ඉදිරියට යන්න"], ["ta-IN", "தொடரவும்"],
    ["te-IN", "కొనసాగించండి"],
  ]) {
    check(locale, label);
    const wrong = locale === "kn-IN" ? "जारी रखें" : "ಮುಂದುವರಿಸಿ";
    assert.throws(() => check(locale, wrong),
      { message: "Unexpected dominant Indic script in " + locale + " artworkFeedback.continue" });
  }
  assert.throws(() => check("as-IN", "जारी रखें"), /dominant Indic script/);
  assert.throws(() => check("as-IN", "পৰৱৰ্তী बटन दबाएँ"), /dominant Indic script/);
  assert.throws(() => checkStrings(source, "as-IN", { ...source,
    "headerSearch.a": "Wave {category} के लिए खोजें {query}",
  }), /dominant Indic script/);
});

test("keeps language names, source labels and protocol terms out of Indic script counts", () => {
  const check = (original, value) => checkStrings(
    { "controls.example": original }, "as-IN", { "controls.example": value }, false, "sitewide");
  check("Hindi", "हिन्दी");
  check("Choose Kannada", "ಕನ್ನಡ বাছক");
  check("Kannada.", "ಕನ್ನಡ।");
  check("Open “जारी रखें”", "“जारी रखें” খোলক");
  check("Wave · TDH · Safe{Wallet} · {count}", "Wave · TDH · Safe{Wallet} · {count}");
  check("Continue", "আগবাঢ়ক।");
  check("Select Continue", "“जारी रखें” বাছনি কৰক");
  check("OK", "ठीक");
  assert.throws(() => check("Wave · Continue", "Wave · जारी रखें"), /dominant Indic script/);
});

test("a context change invalidates a previous review", () => {
  assert.notEqual(revision([source, "status"]), revision([source, "tooltip"]));
});

test("community changes leave the original AI review attached to its own text", () => {
  const original = { status: "ai-reviewed", reviewRevision: revision(["v1", source]) };
  assert.equal(reviewStatus(original, "v1", source), "ai-reviewed");
  assert.equal(reviewStatus(original, "v2", source), "changed since review");
  assert.equal(reviewStatus(original, "v1", { ...source, extra: "new message" }), "changed since review");
});

test("translation context includes the correct screen, glossary and target language", () => {
  const brief = makeBrief("pt-BR");
  assert.ok(brief.glossary.Wave.guidance);
  assert.equal(brief.context.prefix, "headerSearch.");
  assert.equal(brief.target, "pt-BR");
  assert.equal(brief.inheritsSource, false);
  assert.equal(makeBrief("en-GB").inheritsSource, true);
  assert.throws(() => makeBrief("unknown"));
});

const artwork = makeBrief("en-US", "artwork-share").source;
function check(patch) {
  assert.throws(() => checkStrings(artwork, "en-US", { ...artwork, ...patch }, false, "artwork-share"));
}

test("UK artwork wording can diverge from inherited English as a complete draft", () => {
  const entries = { ...artwork, "artworkShare.title": "Share this artwork" };
  assert.throws(() => checkStrings(artwork, "en-GB", {}, true, "artwork-share"));
  assert.throws(() => checkStrings(artwork, "en-GB", entries, true, "artwork-share"),
    /change the en-GB status to draft/);
  checkStrings(artwork, "en-GB", entries, false, "artwork-share");
  delete entries["artworkShare.title"];
  assert.throws(() => checkStrings(artwork, "en-GB", entries, false, "artwork-share"));
});

test("landscape ratios use the locale decimal separator and preserve commas in labels", () => {
  const ratioCheck = (locale, landscape) => {
    const entries = { ...artwork, "artworkShare.format.landscape": landscape };
    return () => checkStrings(artwork, locale, entries, false, "artwork-share");
  };
  assert.doesNotThrow(ratioCheck("de-DE", "Querformat, Web · 1,91:1"));
  assert.throws(ratioCheck("de-DE", "Querformat · 1.91:1"));
  assert.throws(ratioCheck("en-US", "Landscape · 1,91:1"));
  assert.doesNotThrow(ratioCheck("en-US", "Landscape · 1.91:1"));
});

test("artwork strings reject line breaks, lost placeholders and bad controls", () => {
  check({ "artworkShare.copyLink": "Copy link · <b>" });
  check({ "artworkShare.copyLink": "Copy link\n extra" });
  check({ "artworkShare.copyLink": "Copy link {title}" });
  check({ "artworkShare.captionWithoutArtist": "{title}\n{collection}" });
  check({ "artworkShare.captionWithArtist": "{title}\n{artist}\n{collection}\n{url}" });
  check({ "artworkShare.ready": "Ready\u0007!" });
});

test("artwork strings enforce accessible distinct Copy buttons and platform names", () => {
  check({ "artworkShare.copyCaption": "Copy link" });
  check({ "artworkShare.copy": "Copy", "artworkShare.copyLink": "Link" });
  check({ "artworkShare.copyCaption": "Caption" });
  check({ "artworkShare.facebook": "Meta" });
  check({ "artworkShare.farcaster": "Warpcast" });
  check({ "artworkShare.x": "Twitter" });
  check({ "artworkShare.instagramHelp": "Help" });
});

test("artwork strings require save failure messages and unchanged ratios", () => {
  check({ "saveToDevice.failed": "" });
  const missing = { ...artwork };
  delete missing["saveToDevice.denied"];
  assert.throws(() => checkStrings(artwork, "en-US", missing, false, "artwork-share"));
  check({ "artworkShare.imageDetails": "PNG · {width} × {height} · extra" });
  for (const [key, value] of [["portrait", "4:5"], ["square", "1:1"], ["story", "9:16"], ["landscape", "1.91:1"]]) {
    check({ [`artworkShare.format.${key}`]: `PNG · ${value} · changed` });
  }
});

const page = makeBrief("en-GB", "page-share");

test("page sharing covers all locales, with a full UK catalog", () => {
  const report = checkCatalog("page-share");
  assert.deepEqual(Object.keys(report.reviews).sort(), Object.keys(checkCatalog().reviews).sort());
  assert.equal(report.messages, 62);
  assert.equal(page.context.prefix, "headerShare.");
  assert.ok(page.source["headerPageShare.trigger.ariaLabel"]);
  assert.equal(Object.keys(page.current).length, report.messages);
  assert.throws(() => checkStrings(page.source, "en-GB", {}, true, "page-share"));
  const draft = { ...page.source, "headerShare.shareModal.title": "Share page" };
  assert.throws(() => checkStrings(page.source, "en-GB", draft, true, "page-share"), /status to draft/);
  checkStrings(page.source, "en-GB", draft, false, "page-share");
});

test("page sharing preserves accessible labels, status and retry instructions", () => {
  for (const [key, replacement] of [
    ["trigger.ariaLabel", "Open page options"],
    ["copy.ariaLabel", "Copy"],
    ["copy.failed", "Copied"],
    ["connectionNotice.errorMessage", "Try again."],
    ["shareModal.backdropAriaLabel", "Close share modal"],
    ["connectModal.backdropAriaLabel", "Close connect device modal"],
    ["connectModal.as", "Connect"],
    ["connectModal.secure", "Connect only"],
    ["connectModal.asSecure", "Connect as {name}"],
    ["connectModal.desktopMinimumVersion", "Requires 6529 Desktop Classic."],
    ["connectModal.newDesktopTitle", "Connect 6529 Desktop Classic"],
    ["core.open", "Open in 6529 Desktop"],
    ["qr.secureAlt", "Current page QR code"],
    ["qr.shareConnectionAlt", "Connect 6529 Mobile"],
    ["social.x", "Share on Xbox"],
    ["social.farcaster", "Share on Warpcast"],
  ]) {
    const changed = { ...page.source, ["headerShare." + key]: replacement };
    assert.throws(() => checkStrings(page.source, "en-US", changed, false, "page-share"), key);
  }
});

test("sitewide translation excerpts keep the original formatting and meaning cues", () => {
  const sample = {
    "waves.example": "Wave {name}\nSend **2 ETH** to @{handle}",
    "waves.other": "Back",
  };
  const checkValue = (value) => checkStrings(sample, "fr-FR", { "waves.example": value }, false, "sitewide");
  const text = "Wave {name}\nEnvoyer **2 ETH** à @{handle}";
  checkValue(text);
  for (const part of ["Wave", "{name}", "\n", "**", "2", "ETH", "@", "{handle}"]) {
    assert.throws(() => checkValue(text.replace(part, "")));
  }
  for (const suffix of ["<b>", "{count}", "{", "\u202e", " https://example.org", " [link](other)"]) {
    assert.throws(() => checkValue(text + suffix));
  }
  assert.throws(() => checkStrings(sample, "fr-FR", {}, false, "sitewide"));
  assert.throws(() => checkStrings(sample, "fr-FR", { "waves.typo": "Retour" }, false, "sitewide"));
});

test("sitewide source and translations agree with their manifest", () => {
  const catalog = checkCatalog("sitewide");
  assert.equal(catalog.locales, 76);
  assert.equal(catalog.reviews["en-US"], "source");
  assert.equal(catalog.counts["en-US"], catalog.messages);
  for (const [locale, count] of Object.entries(catalog.counts)) {
    if (locale === "en-GB") assert.ok(count > 0 && count < catalog.messages);
    else assert.equal(count, catalog.messages, locale);
  }
  assert.ok(makeBrief("ko-KR", "sitewide").current["navigation.skipToMain"]);
});

// This guards against identical labels. Review the meaning of each address separately.
test("delegated minting distinguishes the represented address from the recipient", () => {
  const catalog = checkCatalog("sitewide");
  const source = makeBrief("en-US", "sitewide").current;
  for (const locale of Object.keys(catalog.counts)) {
    const { current } = makeBrief(locale, "sitewide");
    const get = key => current[key] ?? source[key];
    for (const [left, right] of [
      ["nextgenActions.mintFor", "nextgenActions.mintTo"],
      ["nextgenActions.mintForHint", "nextgenActions.recipientHint"],
      ["transactions.records.forIdentity", "transactions.fields.recipient"],
    ]) {
      assert.notEqual(get(left).normalize().toLocaleLowerCase(locale),
        get(right).normalize().toLocaleLowerCase(locale), locale + " " + left);
    }
  }
});

test("EMMA export names start with the visible label", () => {
  const source = { "emma.review.share": "Share", "emma.review.shareAsset": "Share {asset} CSV" };
  const checkExport = (name) => checkStrings(source, "de-DE",
    { "emma.review.share": "Teilen", "emma.review.shareAsset": name }, false, "sitewide");
  checkExport("Teilen – {asset}-CSV");
  assert.throws(() => checkExport("{asset}-CSV teilen"), /visible label/);
});

test("download accessible names retain the visible label", () => {
  const source = { "media.download": "Download", "saveToDevice.downloadNamed": "Download {name}" };
  const checkDownload = (name) => checkStrings(source, "ja-JP",
    { "media.download": "ダウンロード", "saveToDevice.downloadNamed": name }, false, "sitewide");
  checkDownload("ダウンロード – {name}");
  assert.throws(() => checkDownload("{name}をダウンロード"), /visible label/);
});

test("drag-and-drop instructions distinguish the verb from the post type", () => {
  const source = { "drop.upload.dropHere": "Drop files here", "drop.title": "View Drop" };
  const check = (entries) => checkStrings(source, "fr-FR", entries, false, "sitewide");
  check({ "drop.upload.dropHere": "Déposez les fichiers ici" });
  assert.throws(() => check({ "drop.title": "Voir le message" }), /Missing Drop/);
});

test("Brazilian Portuguese names a Drop post as a postagem", () => {
  const source = { "drop.title": "View Drop", "drops.title": "Drops", "drop.pair": "Drop or Drop" };
  const check = (locale, entries) => checkStrings(source, locale, entries, false, "sitewide");
  check("pt-BR", { "drop.title": "Ver postagem", "drops.title": "Postagens", "drop.pair": "Drop ou postagem" });
  assert.throws(() => check("pt-BR", { "drop.title": "Ver publicação" }), /Missing Drop/);
  assert.throws(() => check("pt-BR", { "drop.pair": "Drop ou publicação" }), /Missing Drop/);
  assert.throws(() => check("es-ES", { "drop.title": "Ver postagem" }), /Missing Drop/);
  const more = { "forge.title": "Drop Forge", "reply.placeholder": "Drop a reply" };
  checkStrings(more, "pt-BR", { "forge.title": "Drop Forge", "reply.placeholder": "Postar uma resposta" }, false, "sitewide");
});

test("browser signing instructions use the displayed heading and turn-off action", () => {
  const source = {
    "browserConnector.network.grantOff": "Choose Turn off under Sign on this browser.",
    "chainIdentity.session.heading": "Sign on this browser",
    "chainIdentity.session.disable": "Turn off",
  };
  const labels = {
    "chainIdentity.session.heading": "Firmar en este navegador",
    "chainIdentity.session.disable": "Desactivar",
  };
  const check = (text) => checkStrings(source, "es-ES", {
    ...labels, "browserConnector.network.grantOff": text,
  }, false, "sitewide");
  check("En «Firmar en este navegador», elige «Desactivar».");
  assert.throws(() => check("En «Iniciar sesión», elige «Desactivar»."), /session\.heading/);
  assert.throws(() => check("En «Firmar en este navegador», elige «Activar»."), /session\.disable/);
  assert.throws(() => checkStrings(source, "es-ES", labels, false, "sitewide"), /session\.heading/);
  checkStrings(source, "en-GB", { "chainIdentity.session.heading": "Sign on this browser" }, false, "sitewide");
  checkStrings(source, "es-ES", {
    "browserConnector.network.grantOff": "Elige Turn off en Sign on this browser.",
  }, false, "sitewide");
});

test("offer guidance references the visible collection action", () => {
  const source = { "collect.blend.intro": "Choose Collect now.", "collect.strategy.buy": "Collect now" };
  const check = (text) => checkStrings(source, "tr-TR", {
    "collect.blend.intro": text, "collect.strategy.buy": "Şimdi topla",
  }, false, "sitewide");
  check("Şimdi topla’yı seç.");
  assert.throws(() => checkStrings(source, "tr-TR", {
    "collect.strategy.buy": "Şimdi topla",
  }, false, "sitewide"), /collect\.strategy\.buy/);
  assert.throws(() => check("Şimdi satın al’ı seç."), /collect\.strategy\.buy/);
});

test("sitewide amounts preserve decimal values and distinguish ETH from WETH", () => {
  const check = (source, value, locale = "de-DE") => checkStrings({ "pay.text": source }, locale,
    { "pay.text": value }, false, "sitewide");
  check("1.05 ETH and 2.5 WETH", "2,5 WETH und 1,05 ETH");
  check("Pay 1,234.56 ETH", "1.234,56 ETH zahlen");
  check("Pay 2 ETH", "支付2ETH即可", "zh-Hans");
  assert.throws(() => check("Pay 2 ETH", "2 WETH zahlen"), /Asset mismatch/);
  assert.throws(() => check("Pay 1.05 ETH", "05,1 ETH zahlen"), /Decimal mismatch/);
  assert.throws(() => check("Fee 2.5%", "Gebühr 5,2 %"), /Decimal mismatch/);
});

test("sitewide amounts stay paired with their own asset in either order", () => {
  const check = (source, value) => checkStrings({ pay: source }, "de-DE", { pay: value }, false, "sitewide");
  const source = "Pay 1 ETH and 2 WETH";
  check(source, "Zahle WETH 2 und ETH 1");
  check(source, "2 WETH und 1 ETH zahlen");
  check("1,234.56 ETH and 3.5 WETH", "WETH 3,5 und 1.234,56 ETH");
  assert.throws(() => check(source, "Zahle 2 ETH und 1 WETH"), /Amount and asset/);
  assert.throws(() => check(source, "Zahle ETH 2 und WETH 1"), /Amount and asset/);
  assert.throws(() => check("1.5 ETH and 3.5 WETH", "3,5 ETH und 1,5 WETH"), /Amount and asset/);
  assert.throws(() => check("{a} ETH and {b} WETH", "{b} ETH und {a} WETH"), /Amount and asset/);
  assert.throws(() => check("1 ETH, 1 ETH, 2 WETH", "1 ETH, 1 WETH, 2 ETH"), /Amount and asset/);
});

test("Safe{Wallet} stays literal alongside interpolated fields", () => {
  const check = (value) => checkStrings({ pay: "Safe{Wallet} at {nonce}" }, "de-DE", { pay: value }, false, "sitewide");
  check("Safe{Wallet} bei {nonce}");
  assert.throws(() => check("Bei {nonce} mit {Wallet}"), /Safe/);
  assert.throws(() => check("Safe{Wallet} bei {amount}"), /Placeholder/);
});

test("viewer directions distinguish turning from panning after fallback", () => {
  const labels = {
    "profileCms.interactive.lookLeft": "Look left",
    "profileCms.interactive.panLeft": "Pan left",
    "profileCms.interactive.panRight": "Pan right",
  };
  const check = (pan) => checkStrings(labels, "de-DE", {
    "profileCms.interactive.lookLeft": "Nach links schauen",
    "profileCms.interactive.panLeft": pan,
  }, false, "sitewide");
  check("Nach links verschieben");
  assert.throws(() => check("Nach links schauen"), /Ambiguous viewer action/);
  assert.throws(() => check("Pan right"), /Ambiguous viewer action/);
});

test("sitewide control notes point to a message or a message group", () => {
  const { context, source } = makeBrief("ko-KR", "sitewide");
  const keys = Object.keys(source);
  for (const [id, note] of Object.entries(context.controlGroups)) {
    assert.ok(note.trim(), id);
    assert.ok(Object.hasOwn(source, id) || keys.some((key) => key.startsWith(id + ".")), id);
  }
});

test("Wave controls can place the visible label after the object and keep it while saving", () => {
  const source = {
    "common.save": "Save",
    "waves.streamControls.rep.saveAccessibleLabel": "Save Wave REP",
    "waves.streamControls.rep.savingAccessibleLabel": "Save Wave REP: saving",
  };
  const check = (name) => checkStrings(source, "de-DE", {
    "common.save": "Speichern",
    "waves.streamControls.rep.saveAccessibleLabel": "Wave REP speichern",
    "waves.streamControls.rep.savingAccessibleLabel": name,
  }, false, "sitewide");
  check("Wave REP speichern, Vorgang läuft");
  assert.throws(() => check("Wave REP wird gespeichert"), /Missing visible label/);
});

test("the winning position example remains valid picker input", () => {
  const key = "waves.creationSettings.winners.winningPositionsLabel";
  const check = (value) => checkStrings({ [key]: "Winning Positions (e.g. 1-3, 5, 7-9)" },
    "ja-JP", { [key]: value }, false, "sitewide");
  check("入賞順位（例：1-3, 5, 7-9）");
  assert.throws(() => check("入賞順位（例：1～3、5、7～9）"), /Invalid position example/);
});

test("UK sitewide entries preserve explicit wording and inherit only missing IDs", () => {
  const { source, current, inheritsSource } = makeBrief("en-GB", "sitewide");
  assert.equal(inheritsSource, true);
  assert.equal(makeBrief("de-DE", "sitewide").inheritsSource, false);
  assert.equal(current["desktop.home.playArtwork"], source["desktop.home.playArtwork"]);
  assert.equal(Object.hasOwn(current, "navigation.skipToMain"), false);
  assert.equal(source["navigation.skipToMain"], "Skip to main content");
  assert.ok(Object.keys(current).some(id => current[id] !== source[id]));
  assert.throws(() => checkStrings(source, "en-GB", { "unknown.id": "Extra" }, false, "sitewide"), /Unknown key/);
});

test("sitewide and dedicated catalogs own distinct message IDs", () => {
  const owners = new Map();
  for (const catalog of ["header-search", "artwork-share", "page-share", "sitewide"]) {
    for (const key of Object.keys(makeBrief("en-US", catalog).source)) {
      assert.ok(!owners.has(key), key + " already belongs to " + owners.get(key));
      owners.set(key, catalog);
    }
  }
});

test("sitewide translations retain product terms in imported messages", () => {
  const key = "waves.create.groups.validation.invalidDescription";
  const { source, current } = makeBrief("fr-FR", "sitewide");
  const check = (value) => checkStrings({ [key]: source[key] }, "fr-FR", { [key]: value }, false, "sitewide");
  check(current[key]);
  assert.throws(() => check(current[key].replace("Drop", "soumission")), /Missing Drop/);
  assert.throws(() => check(current[key].replace("Drop", "drop")), /Missing Drop/);
});

test("zone examples, delegation host and consolidation details survive translation", () => {
  const { source, current } = makeBrief("es-ES", "sitewide");
  for (const [key, term] of [
    ["displayTimeZone.search.empty", "Europe/Lisbon"],
    ["identityMove.nftDelegation.arrived", "nftdelegation.com"],
    ["network.tdhConsolidation.rules.effects.body", "00:00 UTC"],
    ["network.tdhConsolidation.rules.effects.body", "CIC"],
    ["network.tdhConsolidation.rules.effects.body", "Genesis/Nakamoto"],
    ["network.tdhConsolidation.rules.effects.body", "Gradient"],
  ]) {
    const check = (text) => checkStrings({ [key]: source[key] }, "es-ES", { [key]: text }, false, "sitewide");
    check(current[key]);
    assert.throws(() => check(current[key].replace(term, term.replace(/[A-Za-z]/u, "x"))), /Changed/);
  }
});

test("wallet prompts remain recognizable in submission and bot guidance", () => {
  const { source, current } = makeBrief("pt-BR", "sitewide");
  for (const [id, literal] of [
    ["memes.submission.signing.review", "Submit a Meme Card to The Memes"],
    ["memes.submission.signing.rabbyDescription", "Unknown Signature Type"],
    ["memes.submission.signing.metamask", "MetaMask"],
    ["memes.submission.signing.rabby", "Rabby"],
    ["tools.botGrant.walletDevice", "this device"],
    ["tools.botGrant.walletDevice", "your posts"],
    ["tools.botGrant.walletShows", "6529 Device Grant"],
  ]) {
    const check = (text) => checkStrings({ [id]: source[id] }, "pt-BR", { [id]: text }, false, "sitewide");
    assert.ok(source[id].includes(literal));
    check(current[id]);
    assert.throws(() => check(current[id].replace(literal, literal.replace(/[a-zA-Z]/u, "x"))), /Changed/);
    assert.throws(() => check(current[id] + " " + literal), /Changed|Number mismatch/);
  }
});

test("instructions to leave an identity name the localized control", () => {
  const message = "chainIdentity.error.REMOVE_NOT_SELF";
  const action = "chainIdentity.wallets.leave";
  const { source, current } = makeBrief("ja-JP", "sitewide");
  const sample = { [message]: source[message], [action]: source[action] };
  const check = (label) => checkStrings(sample, "ja-JP",
    { [message]: current[message], [action]: label }, false, "sitewide");
  check(current[action]);
  assert.throws(() => check("別のボタン"), /must include/);
  const ru = makeBrief("ru-RU", "sitewide").current;
  assert.ok(ru[message].includes(ru[action]));
});

test("unavailable metrics retain their own visible labels", () => {
  const base = "theMemes.card.metric.floorPrice";
  const unavailable = base + "Unavailable";
  const source = { [base]: "Floor Price: {value}", [unavailable]: "Floor Price: N/A" };
  const check = (text) => checkStrings(source, "es-ES",
    { [base]: "Precio mínimo: {value}", [unavailable]: text }, false, "sitewide");
  check("Precio mínimo: N/D");
  assert.throws(() => check("Oferta más alta: N/D"), /Missing metric label/);
  assert.throws(() => check("N/D"), /Missing metric label/);
});

test("sitewide completeness permits inheritance only for UK English", () => {
  const source = { "common.save": "Save", "common.back": "Back" };
  const uk = { inherits: "en-US" };
  const partial = { "common.save": "Save" };
  checkSitewideCoverage(source, "en-GB", uk, partial);
  checkSitewideCoverage(source, "de-DE", {}, { "common.save": "Speichern", "common.back": "Zurück" });
  assert.throws(() => checkSitewideCoverage(source, "en-GB", {}, partial), /explicitly inherit/);
  assert.throws(() => checkSitewideCoverage(source, "en-GB", { inherits: "fr-FR" }, partial), /explicitly inherit/);
  assert.throws(() => checkSitewideCoverage(source, "fr-FR", uk, partial), /Only UK English/);
  assert.throws(() => checkSitewideCoverage(source, "de-DE", {}, partial), /Missing sitewide translation de-DE common.back/);
});

test("German media labels use German spelling in controls and announcements", () => {
  const { current } = makeBrief("de-DE", "sitewide");
  assert.ok(current["media.video.seek"]);
  assert.doesNotMatch(current["media.video.seek"], /Videoposition andern/u);
  for (const [key, text] of Object.entries(current)) {
    if (/^(?:displayTimeZone|drop\.media|qrScanner|media|shareImage)\./u.test(key)) {
      assert.doesNotMatch(text, /Geraet|oeffnen|verfuegbar|unterstuetzt|gueltig|Schliessen|Zurueck|auswaehlen/iu, key);
    }
  }
});

test("fixed slots bind to ordered ranges and survive translation in order", () => {
  const source = { note: "Open {fixed0}Help{fixed1}" };
  const binding = { sha256: "a".repeat(64), ranges: [[5, 6], [10, 12]] };
  const table = { note: binding };
  checkProtectedParts(source, table, "en-US", source);
  checkProtectedParts(source, table, "es-ES", { note: "Abrir {fixed0}Ayuda{fixed1}" });
  checkProtectedParts(source, table, "en-GB", {});
  for (const text of ["{fixed1}Help{fixed0}", "{fixed0}Help", "{fixed0}Help{fixed0}", "Help"]) {
    assert.throws(() => checkProtectedParts(source, table, "es-ES", { note: text }), /slot sequence/);
  }
  assert.throws(() => checkProtectedParts(source, {}, "en-US", source), /Missing protected/);
  assert.throws(() => checkProtectedParts(source, { unknown: binding }, "en-US", source), /Unknown/);
  for (const ranges of [[[0, 2], [1, 3]], [[1, 1]], [[-1, 2]], [[0, 0.5]], []]) {
    assert.throws(() => checkProtectedParts(source, { note: { ...binding, ranges } }, "en-US", source));
  }
});

test("recovery instructions name the Preferences tab and the restore action", () => {
  const { source, current } = makeBrief("de-DE", "sitewide");
  const key = "e2ee.backup.setup.done.body";
  const tab = current["preferences.tabs.security"];
  const restore = current["e2ee.backup.action.restore"];
  assert.equal(tab, "Geräte & Sicherheit");
  assert.equal(current["e2ee.action.devices"], tab);
  assert.equal(current["e2ee.devices.open"], tab);
  assert.ok(current[key].includes(tab) && current[key].includes(restore));
  for (const [label, wrong] of [[tab, "Geräte und Sicherheit"], [restore, current["e2ee.backup.restore.submit"]]]) {
    assert.throws(() => checkInstructions(source, "de-DE", {
      ...current, [key]: current[key].replace(label, wrong),
    }));
  }
});

test("Desktop instructions follow the active controls even if the source changes case", () => {
  const { source, current } = makeBrief("de-DE", "sitewide");
  for (const [key, slot, control] of [
    ["desktopPage.guide.update", 0, "desktopUpdate.download"],
    ["desktopPage.guide.update", 6, "desktopUpdate.openPage"],
    ["desktopPage.knownIssues.body", 2, "desktopWalletRequest.continueInBrowser"],
    ["desktopPage.knownIssues.body", 11, "desktopUpdate.restart"],
    ["desktopPage.knownIssues.body", 13, "desktopUpdate.retry"],
  ]) {
    const label = current[control];
    const quoted = "{fixed" + slot + "}" + label + "{fixed" + (slot + 1) + "}";
    assert.ok(current[key].includes(quoted), control);
    assert.throws(() => checkInstructions(source, "de-DE", {
      ...current, [key]: current[key].replace(quoted, quoted.replace(label, label.toLowerCase())),
    }));
  }
});

test("localized market metrics retain the label and distinguish missing values from zero", () => {
  for (const locale of ["af-ZA", "ar", "as-IN", "az-Latn-AZ", "bg-BG", "bn-BD", "bs-Latn-BA", "ca-ES", "cs-CZ", "cy-GB", "da-DK", "de-DE", "el-GR", "es-ES", "et-EE", "fa-IR", "fi-FI", "fil-PH", "fr-FR", "gl-ES", "gu-IN", "he-IL", "hi-IN", "hr-HR", "hu-HU", "hy-AM", "id-ID", "is-IS", "it-IT", "ja-JP", "jv-ID", "ka-GE", "kk-Cyrl-KZ", "kn-IN", "ko-KR", "ky-KG", "lo-LA", "lt-LT", "lv-LV", "mk-MK", "ml-IN", "mn-Cyrl-MN", "mr-IN", "ms-MY", "mt-MT", "my-MM", "nb-NO", "ne-NP", "nl-NL", "or-IN", "pa-Guru-IN", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "si-LK", "sk-SK", "sl-SI", "sq-AL", "sr-Cyrl-RS", "sv-SE", "sw-KE", "ta-IN", "te-IN", "th-TH", "tr-TR", "uk-UA", "ur-PK", "uz-Latn-UZ", "vi-VN", "zh-Hans", "zh-Hant", "zu-ZA"]) {
    const { current } = makeBrief(locale, "sitewide");
    const missing = current["theMemes.detail.live.market.unavailable"];
    assert.ok(missing && !/^(?:N\/[AD]|Н\/Д|n\. v\.|-|0)$/iu.test(missing), locale);
    assert.notEqual(current["e2ee.backupLine.notApplicable"], missing);
    assert.equal(current["theMemes.detail.art.values.notAvailable"], missing, locale);
    assert.equal(current["theMemes.detail.activity.volume.unavailable"], missing, locale);
    for (const family of ["theMemes", "memeLab"]) {
      const metrics = ["floorPrice", "highestOffer", "marketCap"];
      if (family === "memeLab") metrics.push("volume");
      for (const name of metrics) {
        const key = family + ".card.metric." + name;
        assert.equal(current[key + "Unavailable"], current[key].replace("{value}", missing), locale + " " + key);
      }
    }
  }
});

test("Squiggle spectrum explanations use the locale's decimal separator", () => {
  for (const locale of ["af-ZA", "az-Latn-AZ", "bn-BD", "bs-Latn-BA", "ca-ES", "cs-CZ", "da-DK", "de-DE", "el-GR", "es-ES", "fr-FR", "gl-ES", "hi-IN", "ka-GE", "kk-Cyrl-KZ", "lt-LT", "lv-LV", "mk-MK", "ml-IN", "mr-IN", "ms-MY", "or-IN", "pa-Guru-IN", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "si-LK", "sk-SK", "te-IN", "tr-TR", "uz-Latn-UZ"]) {
    const { current } = makeBrief(locale, "sitewide");
    // Static numeric examples keep the source digits, as in the artwork ratios.
    const format = new Intl.NumberFormat(locale, { numberingSystem: "latn" });
    const samples = { "spectrum.HyperRainbow": 0.5, spectrumsIntro: 0.5, spectrumsLabels: 0.5, spectrumsVonMises: 2.6 };
    for (const [name, value] of Object.entries(samples)) {
      assert.ok(current["museum.squiggle.types." + name].includes(format.format(value)), locale + " " + name);
    }
  }
});

test("file kind labels stay distinct after localization and fallback", () => {
  const archive = "linkPreview.file.kind.archive";
  const unknown = "linkPreview.file.kind.unknown";
  const sample = { [archive]: "Archive", [unknown]: "File" };
  const check = (locale, entries) => checkStrings(sample, locale, entries, false, "sitewide");
  check("es-ES", { [archive]: "Comprimido", [unknown]: "Archivo" });
  assert.throws(() => check("es-ES", { [archive]: "Archivo", [unknown]: "archivo" }), /Duplicate file kind/);
  assert.throws(() => check("pt-BR", { [archive]: "Arquivo", [unknown]: "Arquivo" }), /Duplicate file kind/);
  assert.throws(() => check("en-GB", { [archive]: "File" }), /Duplicate file kind/);
});

test("an internal message ID cannot be its own translation", () => {
  const source = { "timeline.links.uri": "URI" };
  const check = value => checkStrings(source, "vi-VN", { "timeline.links.uri": value }, false, "sitewide");
  assert.throws(() => check("timeline.links.uri"), /Message ID shown/);
  check("URI");
});
