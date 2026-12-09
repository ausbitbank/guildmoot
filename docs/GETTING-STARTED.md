# Getting started

From a fresh Discord account to a running, moderated server. This guide is for
the human. If you are using an AI agent, point it at the repository and let it
follow `AGENTS.md`; it can do the code steps after you create the bot and supply
the token.

You need:

- A Discord account with a verified email.
- A server you own.
- A computer with [Bun](https://bun.sh) 1.4+ (or an agent that can run
  commands).
- About 15 minutes.

## The checklist

- [ ] Create a Discord server (or use one you own).
- [ ] Create an application in the Discord Developer Portal.
- [ ] Copy the **Application ID**.
- [ ] Reset and copy the **Bot Token**.
- [ ] Enable **Server Members Intent** only if you need join alerts or welcome DMs.
- [ ] Invite the bot with the right scopes and permissions.
- [ ] Turn on **Developer Mode** and copy the **Server ID**.
- [ ] Enable **Community** so forums and announcement channels work.
- [ ] Move the bot role above the roles it manages.
- [ ] Configure `reference/.env`.
- [ ] Run `doctor`, `setup`, `doctor`, then `start`.
- [ ] Verify with a non-staff account.

---

## 1. Create the server

1. Open Discord.
2. Click the **+** at the bottom of the server list.
3. Choose **Create My Own** → **For me and my friends**.
4. Name the server and add an icon. The icon is also useful for Community.
5. Do not invite people yet. Finish setup first.

If Discord asks you to verify your email or phone, do that now. Some server and
developer actions are limited until the account is verified.

## 2. Create the application

1. Open <https://discord.com/developers/applications> and log in with the same
   Discord account.
2. Accept the Developer Terms if prompted.
3. Click **New Application**.
4. Give it the same name as your server (or your project) and create it.
5. You land on **General Information**. Copy the **Application ID**. You need it
   for the invite link. It is not secret.

The application and the bot are the same thing in Discord's portal. A bot user
is created automatically with the application. You do **not** need the Public
Key or Client Secret for this bot.

## 3. Get the bot token

1. In the left sidebar, open **Bot**. If you see **Add Bot**, click it first.
2. Under **Token**, click **Reset Token** if you do not see a token.
3. Copy the token immediately. Discord shows it once.
4. Store it in a password manager or directly in `reference/.env` later.

**The token is a password.** Do not paste it into chat, a screenshot, a GitHub
issue, or an AI prompt. If it leaks, click **Reset Token** immediately.

## 4. Configure intents

Still on the **Bot** page, find **Privileged Gateway Intents**.

| Intent | Setting | Why |
| --- | --- | --- |
| **Server Members Intent** | On only if you set `JOIN_ALERTS_ENABLED=true` or the preset has `onboarding.welcomeDm: true` | Join alerts and welcome DMs |
| **Message Content Intent** | **Off** | Guildwright does not read message content |
| **Presence Intent** | **Off** | Not used |

If you enable Server Members Intent, save the page. If Discord says your app
needs verification, leave it off and skip join alerts for now.

## 5. Invite the bot

You can use the portal's install link or a URL. The portal route is easier.

### Option A — portal install link

1. In the left sidebar, open **Installation**.
2. Under **Installation Contexts**, enable **Guild Install**.
3. Under **Default Install Settings** → **Guild Install**:
   - Scopes: `applications.commands` and `bot`.
   - Permissions: select the list below.
4. Copy the **Install Link** and open it.
5. Choose your server and authorize.

### Option B — direct URL

Replace `YOUR_APPLICATION_ID` with the ID from step 2:

```text
https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&permissions=2253226011520176&scope=bot%20applications.commands
```

You can add `&guild_id=YOUR_SERVER_ID` to preselect the server after you copy the
server ID in step 6.

### Permissions

Select these in the portal. The permission integer above is the same set encoded
for the direct URL in Option B.

| Permission | Why |
| --- | --- |
| View Channels | See the managed channels |
| Send Messages | Post starter content, alerts, reports |
| Send Messages in Threads | Reply in help and suggestion threads |
| Create Public Threads | Open announcement and help threads |
| Manage Threads | Tag, rename, and close threads |
| Embed Links | Announcements, reports, embeds |
| Attach Files | Screenshots and exports |
| Read Message History | Resolve reports and context |
| Manage Messages | Purge and remove abuse |
| Manage Roles | Assign self-serve ping and interest roles |
| Manage Channels | Create the layout and apply lockdown |
| Manage Server | AutoMod, verification level, explicit-content filter |
| Moderate Members | Timeouts |
| Pin Messages | Pin starter content and menus |
| View Audit Log | Recommended for investigations |
| Mention Everyone | Required to apply the channel setting that prevents @everyone pings |

The permission integer for this full set is:

```text
2253226011520176
```

Keep all of them selected on the install screen. If you deliberately remove one,
`bun run doctor` will report what is missing.

**Do not grant Administrator.** If something asks for it, the setup is wrong.

## 6. Copy the server ID

1. In Discord, open **User Settings** (gear icon).
2. Go to **Advanced**.
3. Turn on **Developer Mode**.
4. Right-click your server icon in the server list.
5. Click **Copy Server ID**.

That number is your `DISCORD_GUILD_ID`. You can also copy channel and role IDs
the same way; they are useful if you want to adopt existing entities with
`CHANNEL_<KEY>` or `ROLE_<KEY>`.

IDs are not secrets, but keep them out of public repositories and screenshots.

## 7. Enable Community

Forums and announcement channels require a Community server. Only the **server
owner** can enable it.

1. Right-click the server → **Server Settings**.
2. Open **Community** and click **Enable Community**.
3. Follow the prompts. Choose a text channel you are happy to use for Discord
   system notices (you can change it later).
4. Rules screening is optional. Guildwright posts its own rules.

Do this **before** running setup if you can. If Community is off, the bot creates
text channels instead of forums and announcement channels, and warns you. If you
enable Community later, delete the text fallbacks and rerun setup to get forums.

## 8. Move the bot role up

1. Server Settings → **Roles**.
2. Find the bot's role (named after your application).
3. Drag it **above** `Moderator` and every ping, interest, and member role the
   bot must manage.
4. Keep it **below** your human admin/owner role.

Discord only lets a bot manage roles below its highest role. If the bot role is
at the bottom, the role menu will appear to work but assignments will fail.

## 9. Configure the bot

```bash
git clone https://github.com/ausbitbank/guildwright.git
cd guildwright/reference
bun install
cp .env.example .env
```

If you do not have Git, download the repository ZIP from GitHub and open a
terminal in its `reference/` folder instead.

On Windows, use `copy .env.example .env` instead of `cp`.

Or, from the repository root, let the init wizard write the env file:

```bash
npm run init -- --preset oss-project --guild-id YOUR_SERVER_ID
```

It never asks for the token; add it to `reference/.env` afterwards.

Open `reference/.env` from the repository root (or `.env` if you are still in
`reference/`) and fill in:

```dotenv
DISCORD_TOKEN=
DISCORD_GUILD_ID=
PRESET_PATH=../presets/oss-project/preset.json
```

- `DISCORD_TOKEN`: the bot token from step 3.
- `DISCORD_GUILD_ID`: the server ID from step 6.
- `PRESET_PATH`: choose one of the presets in `presets/`. `oss-project` is a
  good default for a product or developer community. See
  [`presets/README.md`](../presets/README.md) for the others.

Never commit `.env`. It is already in `.gitignore`.

If you want a private project copy of a preset, use
`presets/local-<slug>/` (also gitignored) and point `PRESET_PATH` there.

## 10. Run setup

```bash
bun run doctor    # read-only audit
bun run setup     # create or repair the server
bun run doctor    # verify
```

`bun run setup` is safe to run again. It creates missing roles, categories,
channels, starter posts, AutoMod rules, and role menus. It does not delete
anything.

Fix any warnings before continuing. Common ones:

- Missing permission: re-invite the bot with the permission from step 5.
- Bot role too low: move it up in Server Settings → Roles.
- Community off: forums and announcements fell back to text.
- `[PLACEHOLDER]`: edit the preset copy and rerun.

## 11. Start the bot

```bash
bun run start
```

Leave the process running. In Discord, run `/status` in the server. The bot
should report the preset, channel and role counts, and moderation state.

For 24/7 hosting, use the Docker or systemd instructions in
[`reference/README.md`](../reference/README.md) and
[`reference/deploy/`](../reference/deploy/).

## 12. Verify with a second account

Staff accounts bypass channel permissions, so test with a normal account (or ask
a friend):

- [ ] Read-only channels reject messages.
- [ ] Staff channels are invisible.
- [ ] The role menu assigns and removes a ping role.
- [ ] `/report` creates a staff report with Claim/Resolve buttons.
- [ ] `/warn` DMs the member and logs the warning.
- [ ] `/lockdown` and `/unlock` change posting in the expected scope.
- [ ] A message in the honeypot is deleted and times out the author.
- [ ] AutoMod rules exist once each and are enabled.
- [ ] `/status` works.

Once those pass, invite your first members. Read
[`docs/PLAYBOOK.md`](PLAYBOOK.md) for the launch week and weekly rhythm.

When you want RSS/Atom, X/Twitter, GitHub, or webhook posts, add the optional
[`sources/`](../sources/) bridge. It runs separately and sends to the bot's
announcement API.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Bot stays offline | Token wrong or process stopped | Check `DISCORD_TOKEN`, run `bun run start`, read the first error |
| Install link says it cannot be added to a server | Guild Install is disabled | Enable Guild Install on the Installation page, then retry |
| `Invalid Token` | Token was reset or copied with spaces | Reset the token, update `.env`, restart |
| `Unknown Guild` | Wrong server ID | Copy the server ID again with Developer Mode on |
| `Missing Access` or `Missing Permissions` | Invite missing scopes/permissions, or role too low | Re-invite with step 5, move the bot role up |
| Slash commands do not appear | Missing `applications.commands` scope or commands not registered | Re-invite with the scope, set `REGISTER_COMMANDS=true`, restart |
| Forums became text | Community is off | Enable Community, delete the text fallback, rerun setup |
| AutoMod was skipped | Bot lacks Manage Server | Grant it and rerun setup |
| Role menu does nothing | Bot role is below the role | Move the bot role above managed roles |
| `Used disallowed intents` | Server Members enabled in code but not in portal | Enable it on the Bot page, or disable join alerts |
| Database permission error | `reference/data` is not writable | Fix ownership or set `DATABASE_PATH` to a writable path |

Start with `bun run doctor` for any problem. It is read-only and reports the
likely cause.

## Safety

- The token is a password. Never share it or commit `.env`.
- Do not grant Administrator.
- Turn on 2FA for your Discord account and your server.
- Keep the bot role above managed roles, below human admins.
- Review the bot's permissions monthly.
- Back up `reference/data/guildwright.sqlite` if you use the reference bot.
- If the token leaks, reset it in the Developer Portal immediately.

## What you should have now

| Value | Where it goes |
| --- | --- |
| Application ID | Invite URL only (optional `DISCORD_CLIENT_ID`) |
| Bot token | `DISCORD_TOKEN` in `reference/.env` |
| Server ID | `DISCORD_GUILD_ID` in `reference/.env` |
| Preset | `PRESET_PATH` in `reference/.env` |
| Running bot | A process, container, or systemd service |

## Use an agent instead

If you want an agent to do the repository work, copy this into it:

```text
Read the repository at https://github.com/ausbitbank/guildwright and follow its
agent instructions. Set up a Discord server for [PROJECT]. Interview me for the
missing facts, then install and verify it. Never print my token, never commit
.env, and ask before any destructive change.
```

The agent still needs you to create the bot and put the token in
`reference/.env`; it should never ask you to paste the token into chat.
