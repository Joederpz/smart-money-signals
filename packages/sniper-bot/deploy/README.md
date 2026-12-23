# Run the bot on a small cloud server

`setup.sh` turns a fresh Debian or Ubuntu server into one that runs the bot around the clock **in simulation only** and serves the dashboard privately to your own devices. It never asks for or stores a wallet key.

## Pick a server

Both of these run the bot fine. Check each provider's current terms before you sign up; the sign-up and the server are yours to create.

| | Oracle Cloud Always Free | Google Cloud e2-micro |
|---|---|---|
| Machine | `VM.Standard.E2.1.Micro` (1 GB memory), or Ampere A1 up to 2 cores and 12 GB | `e2-micro` (1 GB memory) |
| Cost | Free, public IP included | VM and 30 GB standard disk free in `us-west1`, `us-central1` or `us-east1`; the public IPv4 address is billed at $0.005 an hour (about $3.65 a month) after the first free hour each month |
| Catch | Oracle may take back an Always Free VM that stays under 20% CPU, network (and memory on A1) for 7 days, which a quiet sim bot can be | Only 1 GB of outbound data a month is free |
| Image to pick | Ubuntu (not Oracle Linux) | Debian or Ubuntu, **standard** persistent disk (balanced disk isn't free) |

Sources: [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm), [Google Cloud free tier](https://docs.cloud.google.com/free), [Google external IP pricing](https://cloud.google.com/vpc/network-pricing).

Leave the provider's HTTP and HTTPS firewall options off: the dashboard is reached through Tailscale, so the server needs no open port besides SSH.

## Easiest: let the server set itself up (no SSH)

1. Install [Tailscale](https://tailscale.com/download) on your phone and sign in.
2. In the Tailscale admin console, go to **Settings > Keys > Generate auth key**. Leave **Reusable** off (a one-off key is revoked once the server uses it) and copy the key, which starts with `tskey-auth-`.
3. Open [`oracle-startup.sh`](https://raw.githubusercontent.com/Joederpz/smart-money-signals/main/packages/sniper-bot/deploy/oracle-startup.sh) and copy all of it.
4. Sign up at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/), then in the console open **Compute > Instances > Create instance**.
5. Under **Image and shape**: pick **Canonical Ubuntu**, and an **Always Free** shape (`VM.Standard.A1.Flex` with 1 core and 6 GB, or `VM.Standard.E2.1.Micro` if Ampere is out of capacity).
6. Still under **Image and shape**, select **Show advanced options > Management > Initialization script**, paste the script, and replace the two values at the top: your Tailscale key and a dashboard password you make up (12+ characters, no spaces, quotes, `#` or backslashes).
7. Keep the default networking (public subnet, public IPv4 address on). For SSH keys, let Oracle generate a pair and save the private key in case you ever want to log in, then select **Create**.
8. Wait 10 to 15 minutes. The server shows up in your Tailscale admin console as **sniper-bot**. Open `http://sniper-bot:8787` on your phone with Tailscale on, type any user name and the password you chose.

If it doesn't show up after 20 minutes, the server's setup log is `/var/log/sniper-bot-setup.log` (you'd need SSH or Oracle's console connection to read it). Tailscale signs devices out after 180 days unless you turn off **key expiry** for `sniper-bot` on its Machines page.

The script and the password stay in the server's startup data, which only the server can read. The Tailscale key in it is useless once used, since one-off keys are revoked after use.

## Set it up yourself over SSH

1. Install [Tailscale](https://tailscale.com/download) on your phone and sign in (the Personal plan is free for non-commercial use).
2. Open an SSH terminal on the server (both providers have an "SSH" button in their web console).
3. Paste:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/Joederpz/smart-money-signals/main/packages/sniper-bot/deploy/setup.sh -o setup.sh
   bash setup.sh
   ```

4. When it prints a Tailscale link, open it and sign in with the same account as your phone.
5. At the end it prints the dashboard address and its password. Open the address on your phone (with Tailscale on), enter any user name and the password.

It takes about 5 to 10 minutes on a 1 GB server, most of it building.

## What it changes on the server

- Adds a 1 GB swap file if the server has less than 2 GB of memory.
- Installs `git`, `curl`, `xz-utils` and `openssl` from apt, Node.js 22 from nodejs.org (checked against its SHA-256 list), and Tailscale from Tailscale's apt repository.
- Clones the repo to `~/smart-money-signals`, builds `packages/sdk` and `packages/sniper-bot`.
- Creates `packages/sniper-bot/.env` from `.env.example` if there isn't one, with `LIVE=false`, the dashboard on, a random dashboard password, and the dashboard listening only on the server's Tailscale address.
- Installs a `sniper-bot` systemd service that starts on boot and restarts after a crash. The service sets `LIVE=false` itself, which `.env` can't override, so it can only simulate. The setup refuses to run if your `.env` says `LIVE=true`.

## Day to day

```bash
journalctl -u sniper-bot -f          # watch the log
nano ~/smart-money-signals/packages/sniper-bot/.env   # change settings
sudo systemctl restart sniper-bot    # apply them
sudo systemctl stop sniper-bot       # stop it
bash setup.sh                        # update to the latest code (keeps .env and data)
```

To use your own wallet list (standalone mode), put it in a file on the server and set `STANDALONE_MODE=true` and `WALLETS_FILE=` in `.env`; a free Helius RPC key in `SOLANA_RPC_URL` helps (see "Running for free" in the main README).

`bash setup.sh --no-tailscale` skips Tailscale; the dashboard then only listens on the server itself. `bash setup.sh --tailscale-authkey-file PATH` joins Tailscale with an auth key instead of a sign-in link.
