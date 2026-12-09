# systemd deployment

Assumes:

- the repository is at `/opt/guildmoot`
- Bun is at `/usr/local/bin/bun`
- secrets are in `/etc/guildmoot.env` (mode `0600`)
- state lives in `/var/lib/guildmoot`

## Install

```bash
sudo useradd --system --home /var/lib/guildmoot --shell /usr/sbin/nologin guildmoot
sudo mkdir -p /var/lib/guildmoot
sudo chown guildmoot:guildmoot /var/lib/guildmoot

sudo cp /opt/guildmoot/reference/deploy/guildmoot.service /etc/systemd/system/
sudo systemctl daemon-reload
```

Create `/etc/guildmoot.env`:

```dotenv
DISCORD_TOKEN=
DISCORD_GUILD_ID=
PRESET_PATH=/opt/guildmoot/presets/oss-project/preset.json
DATABASE_PATH=/var/lib/guildmoot/guildmoot.sqlite
LOG_LEVEL=info
HTTP_ENABLED=true
HTTP_HOST=127.0.0.1
HTTP_PORT=8790
```

Then:

```bash
sudo chown root:root /etc/guildmoot.env
sudo chmod 600 /etc/guildmoot.env
sudo chown -R guildmoot:guildmoot /opt/guildmoot/reference
cd /opt/guildmoot/reference && sudo -u guildmoot bun install --frozen-lockfile

# Bun loads .env from the working directory. Use a temporary copy for the
# one-time setup, then remove it so only /etc/guildmoot.env remains.
sudo install -o guildmoot -g guildmoot -m 600 /etc/guildmoot.env .env
sudo -u guildmoot bun run setup
sudo rm .env

sudo systemctl enable --now guildmoot
sudo journalctl -u guildmoot -f
```

## Backup

SQLite runs in WAL mode. The bot ships a consistent online backup command:

```bash
cd /opt/guildmoot/reference
sudo -u guildmoot bun run backup \
  --source=/var/lib/guildmoot/guildmoot.sqlite \
  --out=/var/backups/guildmoot \
  --keep=14
```

Run it from cron or a systemd timer. Test a restore into a scratch directory
before you need it.
