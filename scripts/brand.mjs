#!/usr/bin/env node
/**
 * Build the Guildmoot brand assets from one source image and optionally apply
 * them to the guild and the bot.
 *
 *   node scripts/brand.mjs --source=assets/branding/guildmoot-source.jpg
 *   node scripts/brand.mjs --source=... --out=../guildmoot-fleet/branding/assets --apply
 *
 * The crops come from the bright content bounds of the monogram, so a re-render
 * of the artwork still lands on the mark. The square icon keeps the whole GM
 * mark and fills the leftover height with a blurred, feathered copy of its own
 * backdrop, which avoids hard letterbox bands.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const option = (name) => {
  const hit = args.find((value) => value.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : undefined
}
const root = resolve(import.meta.dirname, '..')
const outDir = option('out') ? resolve(option('out')) : join(root, 'assets', 'brand')
const workDir = join(outDir, 'work')
const apply = args.includes('--apply')
const source = option('source')

if (!source) {
  console.error('usage: node scripts/brand.mjs --source=<image> [--out=<dir>] [--apply]')
  process.exit(1)
}

const magick = (...argv) => execFileSync('magick', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

const [width, height] = magick(source, '-format', '%w %h', 'info:').trim().split(' ').map(Number)

// Bright-content bounds: the monogram, ignoring the faint starfield.
const bbox = magick(source, '-colorspace', 'gray', '-threshold', '72%', '-format', '%@', 'info:').trim()
const match = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(bbox)
if (!match) {
  console.error(`could not read content bounds from the source (got "${bbox}")`)
  process.exit(1)
}
const [, boxW, boxH, boxX, boxY] = match.map(Number)
const centreX = boxX + boxW / 2
const centreY = boxY + boxH / 2

mkdirSync(outDir, { recursive: true })
mkdirSync(workDir, { recursive: true })
const tmp = (name) => join(workDir, name)

// Square icon: crop a band around the mark, scale to 1024 wide, then extend the
// height to a square with a blurred copy of the same band. The sharp layer is
// feathered so the two meet without a seam.
const cropW = Math.min(width, Math.round(boxW * 1.22))
const cropX = Math.round(Math.min(Math.max(centreX - cropW / 2, 0), width - cropW))
const bandH = height
const sharpH = Math.round((1024 * bandH) / cropW)
const feather = Math.round(sharpH * 0.14)

const band = tmp('band.png')
magick(source, '-crop', `${cropW}x${bandH}+${cropX}+0`, '+repage', band)

const sharp = tmp('sharp.png')
magick(band, '-filter', 'Lanczos', '-resize', `1024x${sharpH}`, '-unsharp', '0x0.6+0.5+0.02', sharp)

const backdrop = tmp('backdrop.png')
magick(band, '-resize', '1024x1024!', '-blur', '0x40', backdrop)

const mask = tmp('mask.png')
magick(
  '-size', `1024x${Math.round(sharpH / 2)}`, 'gradient:black-white',
  '-size', `1024x${Math.round(sharpH / 2)}`, 'gradient:white-black',
  '-append', '-resize', `1024x${sharpH}!`, mask,
)

const feathered = tmp('feathered.png')
magick(sharp, mask, '-alpha', 'off', '-compose', 'CopyOpacity', '-composite', feathered)

const icon = join(outDir, 'guildmoot-icon.png')
magick(backdrop, feathered, '-gravity', 'center', '-composite', icon)
void feather

// Banner: the source is authored 16:9, so keep the whole frame.
const banner = join(outDir, 'guildmoot-banner.png')
magick(source, '-filter', 'Lanczos', '-resize', '1920x1080^', '-gravity', 'center', '-extent', '1920x1080', banner)

// Social card for link previews and the README header: 2:1, centred.
const card = join(outDir, 'guildmoot-card.png')
magick(source, '-filter', 'Lanczos', '-resize', '1280x640^', '-gravity', 'center', '-extent', '1280x640', card)

// Bot avatar: the same mark, smaller.
const avatar = join(outDir, 'guildmoot-avatar.png')
magick(icon, '-resize', '512x512', avatar)

console.log(`source   ${width}x${height}  content ${boxW}x${boxH}+${boxX}+${boxY}`)
console.log(`icon     ${icon}`)
console.log(`avatar   ${avatar}`)
console.log(`banner   ${banner}`)
console.log(`card     ${card}`)

if (!apply) {
  console.log('\ndry run: pass --apply to upload the icon, banner, and avatar')
  process.exit(0)
}

const token = process.env.DISCORD_TOKEN
const guildId = process.env.DISCORD_GUILD_ID
if (!token || !guildId) {
  console.error('DISCORD_TOKEN and DISCORD_GUILD_ID must be set; load reference/.env first')
  process.exit(1)
}

const dataUri = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`
const api = 'https://discord.com/api/v10'
const auth = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' }

async function patch(path, body, label) {
  const res = await fetch(`${api}${path}`, { method: 'PATCH', headers: auth, body: JSON.stringify(body) })
  if (res.ok) {
    console.log(`applied ${label}`)
    return
  }
  console.log(`skipped ${label}: ${res.status} ${(await res.text()).slice(0, 160)}`)
}

await patch('/users/@me', { avatar: dataUri(avatar) }, 'bot avatar')
await patch(`/guilds/${guildId}`, { icon: dataUri(icon) }, 'guild icon')

const guild = await (await fetch(`${api}/guilds/${guildId}`, { headers: auth })).json()
if (guild.features?.includes('BANNER')) {
  await patch(`/guilds/${guildId}`, { banner: dataUri(banner) }, 'guild banner')
} else {
  console.log('skipped guild banner: the guild does not have the BANNER feature (boost level 2)')
}

writeFileSync(join(outDir, 'README.md'), `# Brand assets

Generated by \`scripts/brand.mjs\` from \`${source.replace(/^\.\//, '')}\`. Do not
edit these files by hand; rerun the script instead.

| File | Use | Size |
| --- | --- | --- |
| \`guildmoot-icon.png\` | Guild icon | 1024 x 1024 |
| \`guildmoot-avatar.png\` | Bot avatar | 512 x 512 |
| \`guildmoot-banner.png\` | Guild banner, when boosted | 1920 x 1080 |
| \`guildmoot-card.png\` | README header and link previews | 1280 x 640 |
`)
