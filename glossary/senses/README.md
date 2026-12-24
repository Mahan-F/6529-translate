# Glossary by sense

English uses one word for several things on 6529. *Drop* can be a post, a
file gesture, an NFT release or part of a product name. This prototype gives
each sense its own entry, starting with Brazilian Portuguese in
[pt-BR.json](pt-BR.json).

It adds to [terms.json](../terms.json) and replaces nothing. Existing tools
read the same files as before. Catalog messages stay as they are.

## Look up a word

Run these from the repository root with Node.js 22 or later.

```sh
node tools/glossary-senses.mjs
node tools/glossary-senses.mjs pt-BR drop
node tools/glossary-senses.mjs pt-BR waves.submissionButtonLabel.defaultDrop
```

The first command prints the full sheet. The others print the senses that
match a word, a sense ID or a listed message ID. Every run validates the
file first. Message text comes from the current catalogs.

One message can show several senses. `waves.mobile.profileFeed.subtitle` is
*Featured drops from profile waves*, so it is listed under both Wave and Wave
Drop. Looking up its ID prints both, in file order.

## What a first-time reader sees

| Sense | In pt-BR | Likely first reading | What it is | Verdict |
| --- | --- | --- | --- | --- |
| Wave | Wave | A sea wave, sound or trend | A community space | Keep the name and explain it once |
| Wave Drop | postagem, postar | Sharing a post | Sharing a post in a Wave | Translation is clearer |
| Dropping a file | soltar | Letting go of a file here | Adding a file to an upload area | Translation is clearer |
| NFT release | Drop | A launch, for those who know the word | A card or collection release | Keep, with a card or date nearby |
| Drop Forge | Drop Forge | A named place, purpose unknown | The tool for preparing and launching cards | Keep the full name |
| To mint | emitir, emissão | Issuing something, perhaps a document | Issuing a token on-chain | Translation is clearer. Name the token nearby |

The full comparison is in `firstTimeReader` for each sense, next to the
control it describes. These readings are editorial predictions drafted with
AI assistance. They were checked against catalog text and any screen notes
in the catalogs, not with real readers or in the running app. A Brazilian Portuguese speaker
should review them before anyone relies on them.

## Format

Each locale has one `<locale>.json` file. A sense has these fields.

| Field | Purpose |
| --- | --- |
| `id`, `label`, `meaning` | Name and define one sense. Each must be unique in the file. |
| `glossaryTerm` | The related key in `terms.json`, or `null`. |
| `sourceForms`, `targetForms` | Words to look up in English and in the target language. |
| `decision` | `keep` for English forms or `translate` for local ones. |
| `guidance`, `contrastWith` | How to write it, and the senses it is confused with. |
| `catalogIds` | Representative messages, written as `catalog/message.id`. Senses may share a message, but each sense lists it once, either here or in one exception. |
| `example` | An original fictional sentence in both languages. |
| `exceptions` | Rules for messages that look like this sense but need other wording or care. |
| `firstTimeReader` | A `control`, its likely `reading`, its `actual` effect and a `recommendation`. |

To try another language, copy the structure and write that language's own
decisions. The pt-BR choice of *postagem* does not carry over. Then run the
tool with the new locale and `node --test`.

The tool checks structure and that each message ID resolves in both locales.
It follows the fallback declared in each catalog's `manifest.json`, through
`inherits` or an `inherited` status. Only UK English uses this today. For
example, `navigation.waves.discover` has no `en-GB` entry, so a UK sheet shows
*Discover Waves (inherited from en-US)*. In code, `lookupMessage` returns
`inheritedFrom`, which is `en-US` here and `null` when the locale has its own
entry. An ID missing from any other locale, or from the fallback too, is an
error.

The tool cannot tell whether a message fits its sense. If a listed ID is renamed
or removed, the check fails until the reference is updated.

## License

The original definitions, examples and editorial guidance in this directory
are dedicated under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/).
This dedication only covers contributions whose authors can grant it.
Trademarks and third-party rights remain with their owners.
The software and all message catalogs, including catalog text printed by the
tool, use [Apache-2.0](../../LICENSE).
