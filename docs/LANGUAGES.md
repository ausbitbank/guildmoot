# Language rooms

Communities often need a small set of localized channels. Add them to a preset
with the generator rather than hand-editing twelve near-identical entries.

```bash
node scripts/add-languages.mjs presets/oss-project/preset.json --languages=de,en,fr,es,ja --create-category
```

Useful forms:

```bash
# Every language in the catalog
node scripts/add-languages.mjs presets/oss-project/preset.json --all --create-category

# Add missing rooms and sort the whole language block to this order
node scripts/add-languages.mjs presets/oss-project/preset.json \
  --languages=de,en,fr,it,pl,es,pt-BR,tr,zh-CN,zh-TW,ja,ko --reorder --create-category

# Refresh topics on existing language rooms
node scripts/add-languages.mjs presets/oss-project/preset.json --languages=de,en --update-topics

# Inspect the change without writing
node scripts/add-languages.mjs presets/oss-project/preset.json --all --create-category --dry-run
```

## Catalog

| Code | Key | Label |
| --- | --- | --- |
| `de` | `deutsch` | Deutsch |
| `en` | `english` | English |
| `fr` | `french` | Français |
| `it` | `italian` | Italiano |
| `pl` | `polish` | Polski |
| `es` | `spanish` | Español |
| `pt-BR` | `portuguese-brasil` | Português (Brasil) |
| `tr` | `turkish` | Türkçe |
| `zh-CN` | `chinese-simplified` | 简体中文 |
| `zh-TW` | `chinese-traditional` | 繁體中文 |
| `ja` | `japanese` | 日本語 |
| `ko` | `korean` | 한국어 |

Aliases: `pt` maps to `pt-BR`, `zh` to `zh-CN`, and `cn` to `zh-CN`. Labels and
keys also work as input, so `--languages=Deutsch,Français` is valid.

## Behaviour

- `--create-category` adds the category with key `languages` and name
  `🌍 Languages` if it is missing. Use `--category=<key>` to target a different
  key and `--category-name=<name>` to change the display name.
- Existing channels are matched by key **or** name. Adding `de` twice, or adding
  German when `deutsch` already exists, does not create a second room.
- New channels use `type: "text"`, `access: "open"`, and the localized topic
  from the catalog. Adjust access afterwards if your language rooms are
  members-only.
- By default new rooms append to the existing language block. `--reorder` sorts
  the entire block into the order you passed.
- `--update-topics` is the only way existing topics are changed.
- The command validates the preset before writing. Invalid edits are not saved.

Keys and channel names stay ASCII so they are easy to mention and search. Topics
use the language's own script.

## After adding

```bash
node scripts/validate-presets.mjs
cd reference && bun run setup
```

`/setup` is idempotent: it creates the missing channels, reuses the existing
ones, and applies the category's access rules. Native onboarding does not include
language channels automatically; add one only if it belongs in the default set.
