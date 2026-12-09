# systemd deployment

Assumes:

- the repository is at `/opt/guildwright`
- Bun is at `/usr/local/bin/bun`
- secrets are in `/etc/guildwright.env` (mode `0600`)
- state lives in `/var/lib/guildwright`

## Install

```bash
sudo useradd --system --home /var/lib/guildwright --shell /usr/sbin/nologin guildwright
sudo mkdir -p /var/lib/guildwright
sudo chown guildwright:guildwright /var/lib/guildwright

sudo cp /opt/guildwright/reference/deploy/guildwright.service /etc/systemd/system/
sudo systemctl daemon-reload
```

Create `/etc/guildwright.env`:

```dotenv
DISCORD_TOKEN=
DISCORD_GUILD_ID=
PRESET_PATH=/opt/guildwright/presets/oss-project/preset.json
DATABASE_PATH=/var/lib/guildwright/guildwright.sqlite
LOG_LEVEL=info
HTTP_ENABLED=true
HTTP_HOST=127.0.0.1
HTTP_PORT=8790
```

Then:

```bash
sudo chown root:root /etc/guildwright.env
sudo chmod 600 /etc/guildwright.env
sudo chown -R guildwright:guildwright /opt/guildwright/reference
cd /opt/guildwright/reference && sudo -u guildwright bun install --frozen-lockfile

# Bun loads .env from the working directory. Use a temporary copy for the
# one-time setup, then remove it so only /etc/guildwright.env remains.
sudo install -o guildwright -g guildwright -m 600 /etc/guildwright.env .env
sudo -u guildwright bun run setup
sudo rm .env

sudo systemctl enable --now guildwright
sudo journalctl -u guildwright -f
```

## Backup

SQLite runs in WAL mode. The bot ships a consistent online backup command:

```bash
cd /opt/guildwright/reference
sudo -u guildwright bun run backup \
  --source=/var/lib/guildwright/guildwright.sqlite \
  --out=/var/backups/guildwright \
  --keep=14
```

Run it from cron or a systemd timer. Test a restore into a scratch directory
before you need it.
