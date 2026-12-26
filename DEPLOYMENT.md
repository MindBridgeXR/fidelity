# Ubuntu 24.04 Lightsail deployment

Target: `git@github.com:MindBridgeXR/fidelity.git`, served at
`https://app.joinfidelity.site` on one Ubuntu 24.04 Lightsail instance.
These are operator instructions; preparing this repository does not deploy it.

## Domain suspension and Safe Browsing review

Investigation on December 13, 2026 found `serverHold` in the Radix registry
record for `joinfidelity.site`; Spaceship also displayed a suspension. The owner
supplied Radix's reason: Google Safe Browsing / Social Engineering. Public DNS
returned NXDOMAIN. The configured AWS nameserver still returned the existing
application address. Neither the apex nor `www` had an A/CNAME record in that
zone; the canonical application hostname is `app.joinfidelity.site`.

Direct, hostname-verified HTTPS to the existing server returned 200 for health
and readiness. The Let's Encrypt certificate covers `app.joinfidelity.site` and
expires March 8, 2027. SSH host-key verification confirmed the same server as
the earlier deployment. The application root filesystem was read-only, the
release worktree was clean, and no changed application files or remote script
tags were found in the inspected runtime. These are bounded checks, **not** a
claim that every URL is harmless or that Google's classification is mistaken.

The public root previously redirected straight to staff login. Enrollment and
verification pages did not explicitly explain the merchant/platform relationship.
The remediation adds a public service explanation at `/` and `/about`, a factual
data-use explanation at `/privacy`, and platform/merchant disclosures beside
customer and staff flows. Personal cards remain noindex and protected initial
pass issuance still requires genuine approved verification. All visitors receive
the same explanations; there is no bot-specific content, forced download, new
domain, or warning bypass. No operator identity, support mailbox or certification
has been invented. A real public operator/contact remains an owner-provided item.

Google's exact flagged URL/content is still unconfirmed. The owner supplied only
the domain name, not a Search Console sample URL. Google's
[third-party service guidance](https://developers.google.com/search/docs/monitor-debug/security/social-engineering)
explicitly calls for clear service branding and an explanation of its relationship
to the merchant. This supports the clarity changes; it does not prove they caused
the original listing or guarantee delisting.

After deploying and verifying the changes:

1. Inspect the domain property's **Security & Manual Actions → Security Issues**
   in [Google Search Console](https://search.google.com/search-console). Address
   every reported category/example URL. Verify no unauthorized property owners
   were added. If no example is supplied, include that fact in the request.
2. Request a security review describing the actual changes and tests. Google's
   [review instructions](https://support.google.com/webmasters/answer/9044101)
   are current; the old URL-removal link in the registry screenshot is not a
   substitute for a Safe Browsing security review. If the classification is
   believed to be erroneous after investigation, Google's official
   [incorrect-warning report](https://www.google.com/safebrowsing/report_error/)
   is linked from its social-engineering guidance.
3. If serverHold prevents Google from fetching the corrected canonical site,
   ask Spaceship/Radix for their supported process for enabling review access.
   Do not report the site as already delisted or mark the registry's completion
   checkbox until the stated review requirements have actually been completed.
4. Follow [Radix's unsuspension process](https://abuse.radix.website/unsuspension)
   after actually completing the steps its current portal requests. Provide the
   Google review reference and state accurately whether it is submitted, pending,
   or approved; do not claim delisting while a review is pending. Ask Radix which
   outcome it requires for reinstatement. The registry, not application code or
   a new certificate, removes serverHold.
5. Recheck public DNS, hostname-verified HTTPS, the Security Issues report and
   ordinary browser access. Changing public DNS records alone cannot clear a
   registry hold. Restore the existing canonical address; any future apex/`www`
   homepage also needs intentional DNS and HTTPS configuration rather than an
   assumption that those names already serve the application.

Review text to adapt **only after the changes are live and tested**:

> This domain operates a merchant loyalty-card service. The canonical application
> is https://app.joinfidelity.site. We replaced the anonymous root-to-login redirect
> with a public service explanation, published a data-use explanation, and clearly
> labeled staff sign-in and Fidelity's role on behalf of participating merchants.
> Enrollment identifies the merchant and the purpose of SMS verification. Wallet
> downloads are explicitly requested and require verified enrollment. We checked
> public form destinations, scripts, redirects and deployed-file integrity, and
> tested the updated routes. Please re-evaluate the Social Engineering listing;
> if issues remain, please identify the affected URLs and content so we can
> investigate them. Registry serverHold currently prevents normal DNS resolution;
> please advise if that blocks your inspection of the corrected application.

No Google review, registry appeal, declaration of completion, or support message
is submitted by deploying this code. Those steps require the owner's access and
authorization. Public suspension/review status must be checked separately.

## Permanent Google Search Console HTML ownership proof

Keep `googleaad1c1106bee994b.html` unchanged in Git and at
`/etc/fidelity/site-verification/googleaad1c1106bee994b.html` on the host. This is a
public ownership token, not a credential. The dedicated directory must contain
only public verification files; it is mounted read-only into Caddy independently
of the application image and its temporary cache. Do not remove it after Google
verifies ownership. For initial installation from a reviewed checkout:

```sh
sudo install -d -m 0755 /etc/fidelity/site-verification
sudo install -m 0644 googleaad1c1106bee994b.html /etc/fidelity/site-verification/googleaad1c1106bee994b.html
```

`SEARCH_CONSOLE_HOST=joinfidelity.site` selects the apex hostname. Set its public
DNS A record to the instance's verified static IPv4 address (currently
`100.56.47.201`). The registry's serverHold must also be removed before public
DNS and ACME issuance can work. Uploading the file does not clear a Safe Browsing
listing or a registry suspension. Once delegation/DNS is restored, Caddy obtains
and renews the apex HTTPS certificate automatically, using persistent certificate
storage. `BASE_URL` and all enrollment/Wallet identities remain on the existing
canonical `https://app.joinfidelity.site` origin.

The exact verification path is served directly, without login or redirect, at:

- `https://joinfidelity.site/googleaad1c1106bee994b.html` (requested property)
- `https://app.joinfidelity.site/googleaad1c1106bee994b.html` (app URL-prefix property)

Other apex paths redirect to the canonical application. No directory listing or
arbitrary host filesystem is exposed. HTTP requests on both hostnames, including
the verification path, redirect to the canonical HTTPS application origin. The
requested apex HTTPS property still requires working HTTPS. Verify its
response bytes against the original file and retain it during all future releases.

For a proxy-only update, set `APP_IMAGE` to the existing application image and
run the reviewed release's wrapper with `up -d --no-deps caddy`. Record that release
in `/etc/fidelity/current-proxy-release`; leave `/etc/fidelity/current-release`
unchanged when the application image did not change. When rolling back to code
older than this verification setup, **roll back the app only** using the retained
proxy configuration, rather than replacing Caddy with a pre-verification config.
The persistent file alone cannot keep the URL available if its Caddy route is removed.

## Architecture and prerequisites

- One long-running `app` process serves HTTP and owns the existing continuous
  durable wallet worker. Do not add a second worker, cron drain, or app replica.
  Shutdown drains work; leases/outbox records survive restarts in Atlas.
- Atlas is the only database. `ASSET_STORAGE=database` keeps uploaded merchant
  logos and branding in Atlas. `/tmp/fidelity-assets` is a disposable cache that
  can be recreated from Atlas; it is not the authoritative asset store.
- Caddy publishes TCP 80/443 and UDP 443. The app's port 3000 is never published.
  `TRUST_PROXY_HOPS=1` trusts only the Caddy hop. Production cookies are Secure.
- Caddy's named `fidelity_caddy_data` and `fidelity_caddy_config` volumes persist
  HTTPS state. Always use project name `fidelity`; the wrapper enforces it.
  Do not delete these volumes during updates or rollback.
- The application is UID/GID **1000:1000**, with a read-only root filesystem.
  Apple credentials are read-only bind mounts outside Git and the image.

Create/attach a [Lightsail static IP](https://docs.aws.amazon.com/lightsail/latest/userguide/lightsail-create-static-ip.html).
Set DNS `A app.joinfidelity.site` to that address. Publish an `AAAA` record only
if IPv6 is configured and reachable. In the [Lightsail firewall](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-firewall-rules-reference.html),
allow TCP 80/443 publicly, optionally UDP 443 for HTTP/3, and restrict SSH TCP 22
to your administrative IP. Do not open 3000, 27017, or 5432. Allow outbound DNS,
Atlas SRV endpoints, HTTPS to Twilio/Apple/ACME/registries, and GitHub SSH.
Allow the instance's actual outbound IP in Atlas's network access list.

[Caddy's HTTPS prerequisites](https://caddyserver.com/docs/automatic-https) are DNS,
reachable ports 80/443, and writable persistent certificate storage. Configure
DNS/firewalls before first startup. Docker-published ports can bypass UFW rules;
use the Lightsail firewall as the public boundary and review Docker's guidance.

## 1. Install Docker on Ubuntu

Run on the Lightsail host, not on your Mac. These commands follow
[Docker's official Ubuntu apt-repository installation](https://docs.docker.com/engine/install/ubuntu/),
which supports Ubuntu 24.04 Noble. On a fresh host, install the official packages:

```sh
sudo apt update
sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null <<EOF_DOCKER
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF_DOCKER
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
```

For a host with conflicting distribution packages, review them first with
`dpkg --get-selections docker.io docker-compose docker-compose-v2 docker-doc docker-buildx podman-docker containerd runc`.
Remove only the conflicts following Docker's official instructions before installing.
This runbook keeps Docker commands under `sudo`; adding a user to the Docker group
would grant root-equivalent privileges. Do not install a local database service.

## 2. Read-only GitHub access and release source

Use an existing authorized SSH key or create a dedicated repository
[read-only deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys).
For a new key on Lightsail:

```sh
install -d -m 0700 "$HOME/.ssh"
ssh-keygen -t ed25519 -f "$HOME/.ssh/fidelity_github" -C fidelity-lightsail
```

Add only `fidelity_github.pub` to this repository's GitHub Settings → Deploy keys;
leave write access disabled. Keep the private key on the server. If needed, add
this entry to your existing `~/.ssh/config` using an editor:

```sshconfig
Host github.com
    HostName github.com
    User git
    IdentityFile ~/.ssh/fidelity_github
    IdentitiesOnly yes
```

Check the host key against [GitHub's official SSH fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)
before trusting the first connection. An encrypted key may prompt for its passphrase.
Clone once as `ubuntu`:

```sh
sudo install -d -o ubuntu -g ubuntu -m 0755 /opt/fidelity /opt/fidelity/releases
git clone git@github.com:MindBridgeXR/fidelity.git /opt/fidelity/repository
git -C /opt/fidelity/repository fetch origin --tags
FIDELITY_RELEASE=$(git -C /opt/fidelity/repository rev-parse origin/main)
git -C /opt/fidelity/repository worktree add --detach "/opt/fidelity/releases/$FIDELITY_RELEASE" "$FIDELITY_RELEASE"
FIDELITY_RELEASE_DIR="/opt/fidelity/releases/$FIDELITY_RELEASE"
printf '%s\n' "$FIDELITY_RELEASE"
```

Review that commit before continuing. Each release directory and image is named
with its full Git SHA. Keep previous release directories/images for rollback.
If the chosen worktree already exists, reuse it rather than recreating it.

## 3. Prepare and transfer private configuration

The checked-in `.env.production.example` contains only non-secret identifiers,
paths and placeholder credentials. On your Mac, from the reviewed repository:

```sh
umask 077
cp .env.production.example "$HOME/fidelity-production.env"
nano "$HOME/fidelity-production.env"
```

Replace placeholders privately with the **existing Atlas connection/database**,
your persistent `SESSION_SECRET` if one already exists, working Twilio
account/auth token/Verify service, and existing encrypted-key passphrase.
If no persistent session secret has been configured, this local command generates
one directly into the private file without displaying it. It leaves an existing
non-placeholder value unchanged:

```sh
python3 - <<'PY_SECRET'
from pathlib import Path
import secrets
p = Path.home() / 'fidelity-production.env'
lines = p.read_text().splitlines()
for i, line in enumerate(lines):
    if line.startswith('SESSION_SECRET='):
        value = line.split('=', 1)[1].strip()
        if not value or value.startswith('replace-with-'):
            lines[i] = 'SESSION_SECRET=' + secrets.token_hex(32)
        break
else:
    lines.append('SESSION_SECRET=' + secrets.token_hex(32))
p.write_text('\n'.join(lines) + '\n')
p.chmod(0o600)
print('Private session-secret configuration prepared; no value displayed.')
PY_SECRET
```

Reuse stable secrets; do not regenerate
session secrets or Apple identities for each release. URL-encode the Atlas
password in its URI. Single-quote dotenv values containing `$`, `#` or spaces;
keep this file private and never paste its contents into chat or logs.

The intended non-secret settings are already in the example:

```dotenv
PUBLIC_HOST=app.joinfidelity.site
BASE_URL=https://app.joinfidelity.site
WALLET_MOCK=false
CREDENTIALS_DIR=/etc/fidelity/apple-wallet
APPLE_TEAM_ID=Q69L6F3CJM
APPLE_PASS_TYPE_ID=pass.com.mindbridgexr.fidelity
APPLE_SIGNER_CERT_PATH=/run/credentials/signerCert.fixed.pem
APPLE_SIGNER_KEY_PATH=/run/credentials/signerKey.pem
APPLE_WWDR_CERT_PATH=/run/credentials/wwdr.pem
TWILIO_VERIFY_ALLOWED_COUNTRIES=QA,TN,DZ
```

Confirm those countries remain approved in Twilio Geo Permissions, the service
uses six-digit codes, and trial destinations are verified if the account is
still a trial. No automated deployment check sends SMS or marks verification
approved. Enrollment still requires a genuine server-side Twilio approval.

Use a verified SSH host connection to transfer files. Set `FIDELITY_SSH_KEY` to
your **Lightsail SSH login key**, not the Apple signing key:

```sh
FIDELITY_SSH_KEY="$HOME/.ssh/LightsailDefaultKey.pem"
FIDELITY_SERVER=ubuntu@app.joinfidelity.site
ssh -i "$FIDELITY_SSH_KEY" "$FIDELITY_SERVER" 'umask 077; mkdir -p "$HOME/fidelity-upload"'
scp -i "$FIDELITY_SSH_KEY" \
  /Users/iadhhamdi/Projects/fidelity-main/apple-wallet/signerCert.fixed.pem \
  /Users/iadhhamdi/Projects/fidelity-main/apple-wallet/signerKey.pem \
  /Users/iadhhamdi/Projects/fidelity-main/apple-wallet/wwdr.pem \
  "$HOME/fidelity-production.env" \
  "$FIDELITY_SERVER:fidelity-upload/"
```

On Lightsail, install the files outside the repository. Group **1000** matches
container GID 1000; no world-readable key permissions are needed:

```sh
sudo install -d -o root -g root -m 0755 /etc/fidelity
sudo install -d -o root -g 1000 -m 0750 /etc/fidelity/apple-wallet
sudo install -o root -g root -m 0600 "$HOME/fidelity-upload/fidelity-production.env" /etc/fidelity/production.env
sudo install -o root -g 1000 -m 0640 "$HOME/fidelity-upload/signerCert.fixed.pem" /etc/fidelity/apple-wallet/signerCert.fixed.pem
sudo install -o root -g 1000 -m 0640 "$HOME/fidelity-upload/signerKey.pem" /etc/fidelity/apple-wallet/signerKey.pem
sudo install -o root -g 1000 -m 0640 "$HOME/fidelity-upload/wwdr.pem" /etc/fidelity/apple-wallet/wwdr.pem
sudo stat -c '%a %u:%g %n' /etc/fidelity/production.env /etc/fidelity/apple-wallet /etc/fidelity/apple-wallet/*.pem
```

Verify the install succeeded, then remove only the staging copies:

```sh
rm -- "$HOME/fidelity-upload/fidelity-production.env" "$HOME/fidelity-upload/signerCert.fixed.pem" "$HOME/fidelity-upload/signerKey.pem" "$HOME/fidelity-upload/wwdr.pem"
rmdir "$HOME/fidelity-upload"
```

Never bake these credentials into images, copy them into a release directory,
use build arguments for secrets, or display expanded Compose/environment output.
The overlay uses a read-only bind mount with `create_host_path: false` so a missing
credential directory fails instead of silently becoming an empty directory.

## 4. Build, validate, initialize, start

Use the variables from step 2; in a new SSH session set them to the chosen SHA again.
The wrapper selects both Compose files, the fixed `fidelity` project, the private
`/etc/fidelity/production.env`, and image `fidelity:<release SHA>` without sourcing
secrets into your interactive shell.

```sh
set -euo pipefail
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" config --quiet
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" build --pull app
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" pull caddy
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" run --rm --no-deps app node dist/ops/check-production.js
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" --profile ops run --rm --no-deps db-init
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" up -d --no-build --wait app caddy
```

The preflight runs as the actual **1000:1000** image user and must report
`runtimeUid:1000`, `signingFilesReadable:true`, and `signingCredentialsValid:true`.
It reads the mounted files, decrypts the key in memory, and checks identifiers,
key/certificate match, validity and WWDR signature through the existing loader.
It does not contact Atlas, Twilio, Apple, or the worker. Do not continue on failure;
check directory/group permissions and private settings without printing secrets.
The same preflight runs before every backend container start/restart.

`db-init` only installs the existing indexes and singleton update clock
idempotently. It does not seed accounts, reset data, run backfills, or convert
historical records. The unchanged backend startup also ensures these indexes.
Never run demo fixture, seed, bootstrap, reset, or migration commands as deployment steps.
No separate worker service is needed: backend `onReady` starts its existing
continuous outbox loop, and SIGTERM drains it before disconnecting Atlas.

## 5. Status, logs and acceptance

```sh
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" ps
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" logs --tail=100 app
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" logs --tail=100 caddy
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" exec -T app node dist/ops/wallets.js status
curl --fail --silent --show-error --output /dev/null https://app.joinfidelity.site/healthz
curl --fail --silent --show-error --output /dev/null https://app.joinfidelity.site/readyz
```

Caddy initially obtains its certificate; if HTTPS is not ready yet, inspect its
sanitized logs and DNS/firewall configuration, then retry the curl checks.
Do not use `curl -k` as an acceptance check. App health alone does not prove
Twilio reachability or Apple device installation/APNs delivery.

Manually verify staff role redirects, merchant isolation and subscription checks.
On iPhone: open `/join/<merchant-slug>` → receive SMS on your owned number → verify →
Add to Apple Wallet → tap **Add** → scan in the merchant dashboard → apply/confirm
the displayed discount → check progress and the subsequent Wallet update.
Verify that an actual Apple device registration was observed; download alone is
not installation. Apple `/v1/*` routes retain Wallet-protocol authentication and
do not need staff or enrollment cookies. No production verification bypass exists.
This manual acceptance can send a paid SMS; automated checks do not.

## 6. Update without discarding rollback state

Keep the current SHA (or copy it into the non-secret release record below), fetch
and review the new commit, then create a new detached worktree:

```sh
set -euo pipefail
FIDELITY_PREVIOUS_RELEASE=$(sudo cat /etc/fidelity/current-release)
git -C /opt/fidelity/repository fetch origin --tags
FIDELITY_RELEASE=$(git -C /opt/fidelity/repository rev-parse origin/main)
FIDELITY_RELEASE_DIR="/opt/fidelity/releases/$FIDELITY_RELEASE"
git -C /opt/fidelity/repository worktree add --detach "$FIDELITY_RELEASE_DIR" "$FIDELITY_RELEASE"
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" config --quiet
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" build --pull app
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" run --rm --no-deps app node dist/ops/check-production.js
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" --profile ops run --rm --no-deps db-init
printf '%s\n' "$FIDELITY_PREVIOUS_RELEASE" | sudo tee /etc/fidelity/previous-release > /dev/null
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" up -d --no-build --wait app caddy
curl --fail --silent --show-error --output /dev/null https://app.joinfidelity.site/readyz
printf '%s\n' "$FIDELITY_RELEASE" | sudo tee /etc/fidelity/current-release > /dev/null
printf '%s\n' "$FIDELITY_RELEASE" | sudo tee /etc/fidelity/current-proxy-release > /dev/null
```

For the first deployment, after the HTTPS health checks succeed, record it with:

```sh
printf '%s\n' "$FIDELITY_RELEASE" | sudo tee /etc/fidelity/current-release > /dev/null
printf '%s\n' "$FIDELITY_RELEASE" | sudo tee /etc/fidelity/current-proxy-release > /dev/null
```

The previous-release record is saved before replacement so it also works when an
update fails its startup/health check. In a later/new session, load the current value first:
`FIDELITY_RELEASE=$(sudo cat /etc/fidelity/current-release)`.
These files contain only Git SHAs, never secrets. Update the record after health
checks succeed. If `origin/main` has not changed, reuse the existing worktree/image;
do not overwrite an immutable image tag. Do not prune previous release images,
remove worktrees, run `down -v`, or drop Caddy volumes during the rollback window.
A single-instance replacement may briefly interrupt HTTP requests.

Do not change credentials or `SESSION_SECRET` just because code changed. If a
release requires configuration changes, keep a root-only copy of the prior env
outside Git and review compatibility before updating it. Keep Caddy updates
separate; the update procedure above does not pull a new Caddy image automatically.
Pin its image digest separately if stricter Caddy version reproducibility is required.

## 7. Roll back application code

Set the previous SHA from the record (or an explicitly reviewed compatible release).
Use its retained image with the current proxy configuration; do not rebuild or
remove the permanent verification route by rolling Caddy back with the app:

```sh
set -euo pipefail
FIDELITY_RELEASE=$(sudo cat /etc/fidelity/previous-release)
FIDELITY_PROXY_RELEASE=$(sudo cat /etc/fidelity/current-proxy-release)
FIDELITY_PROXY_DIR="/opt/fidelity/releases/$FIDELITY_PROXY_RELEASE"
sudo docker image inspect "fidelity:$FIDELITY_RELEASE" --format '{{.Id}}'
sudo env APP_IMAGE="fidelity:$FIDELITY_RELEASE" bash "$FIDELITY_PROXY_DIR/deploy/compose.sh" config --quiet
sudo env APP_IMAGE="fidelity:$FIDELITY_RELEASE" bash "$FIDELITY_PROXY_DIR/deploy/compose.sh" run --rm --no-deps -T --interactive=false app node dist/ops/check-production.js
sudo env APP_IMAGE="fidelity:$FIDELITY_RELEASE" bash "$FIDELITY_PROXY_DIR/deploy/compose.sh" up -d --no-build --no-deps --wait app
curl --fail --silent --show-error --output /dev/null https://app.joinfidelity.site/readyz
printf '%s\n' "$FIDELITY_RELEASE" | sudo tee /etc/fidelity/current-release > /dev/null
```

If configuration changed, restore the reviewed root-only prior environment before
running these commands. Rolling back code does **not** reverse purchases,
verification evidence, indexes, or billing changes in Atlas. Only use a release
compatible with current data. No database rollback, destructive migration, seed,
or reset is included. Merchant assets, wallet identities and Caddy certificates
are retained. Use Atlas-managed backups for independently approved data recovery.

## Local validation and remaining host checks

Run `pnpm typecheck`, `pnpm build`, and the focused unit tests in
`tests/unit/production.test.ts`. They cover production configuration rejection and
restoration of assets after local-cache loss without connecting to a database.
The GitHub `container` job builds the production image, checks UID/GID and
production dependency imports without network, and validates the Caddyfile.
It starts neither the backend nor an SMS/Wallet transaction.

Actual image build/start, Linux mount readability, public DNS/TLS, Atlas network
access, real SMS and device/APNs acceptance require Docker/the target host.
Do not claim those checks have passed based only on local TypeScript tests.

Preparation checks on December 7, 2026: merged Compose configuration validated with
the checksum-verified official Compose 5.8.1 CLI and placeholder-only inputs;
pinned pnpm 10.18.3 frozen-lock validation, TypeScript build/typecheck, lint,
formatting and 33 focused unit tests passed. The real signing files loaded and
validated under local non-root UID 501 without network calls. An ephemeral
in-process session secret was used only for that offline check; no private
configuration or staff session was changed. Container UID 1000 readability and
an actual image build remain host/CI checks because no local Docker engine is
installed. No Atlas connection, initialization, SMS, APNs call or deployment was run.

## Optional Google Wallet loyalty passes

Google Wallet is independent of Apple and is disabled by default. This release
reuses `Pass.googleObjectId` (unique), the existing merchant membership, QR token,
published program, and durable `WalletDelivery` queue. It does not migrate live
memberships. `GoogleWalletProvisioning` records an explicit, verified request,
not a save/installation. Existing purchases, identities, Apple registrations,
roles and billing permissions are unaffected. Do not change issuer IDs after
provisioning without a reviewed identity transition.

### Private setup and configuration

In Google Cloud project `fidelity-518817`, enable the Google Wallet API. The
service account `fidelity-wallet@fidelity-518817.iam.gserviceaccount.com` must be a
Developer on issuer **3388000000023264826** in Google Pay & Wallet Console (this
is separate from Cloud IAM). Keep the issuer as a string. Use a downloaded
service-account JSON key; do not put the JSON or key in an environment value.
The implementation uses `google-auth-library` and the existing Google Wallet
REST SDK. It does not need a native Android app, Android signing key or OAuth
consent from enrolled customers.

For local execution, keep the JSON **outside this checkout** and set these in
server-only `.env` (substitute the real private absolute path):

```dotenv
GOOGLE_WALLET_ENABLED=true
GOOGLE_ISSUER_ID=3388000000023264826
GOOGLE_SERVICE_ACCOUNT_JSON_PATH=/Users/iadhhamdi/Projects/fidelity-credentials/google-service-account.json
BASE_URL=https://app.joinfidelity.site
WALLET_MOCK=false
```

Leave `GOOGLE_SERVICE_ACCOUNT_JSON` unset. Keep existing Apple, Twilio, session,
and Atlas settings. `pnpm dev` runs the backend and continuous wallet worker;
`pnpm build && pnpm start` runs the compiled application. Local localhost URLs
cannot serve Google's public images. Real device testing needs this release
running on the configured HTTPS origin; a local render does not provide that.
No tunnel is created automatically. With `GOOGLE_WALLET_ENABLED=false`, the key
is not read and Google configuration cannot disable Apple or the backend.

On Lightsail, use the existing private read-only credential directory:

```dotenv
# /etc/fidelity/production.env (root-only)
GOOGLE_WALLET_ENABLED=true
GOOGLE_ISSUER_ID=3388000000023264826
GOOGLE_SERVICE_ACCOUNT_JSON_PATH=/run/credentials/google-service-account.json
```

The existing `CREDENTIALS_DIR=/etc/fidelity/apple-wallet` bind mount exposes this
file read-only at `/run/credentials/google-service-account.json`. Preserve the
Apple files and their paths. Transfer the JSON over host-key-verified SSH/SCP
using the existing deployment SSH key, for example:

```sh
scp -i "$FIDELITY_SSH_KEY" /private/path/google-service-account.json \
  "$FIDELITY_SERVER:/home/ubuntu/fidelity-upload/google-service-account.json"
# On the server, install with read access for runtime GID 1000:
sudo install -o root -g 1000 -m 0640 \
  /home/ubuntu/fidelity-upload/google-service-account.json \
  /etc/fidelity/apple-wallet/google-service-account.json
```

Use a private upload directory and preserve the credential directory's existing
traverse permissions for the runtime user. Do not make the key world-readable,
copy it under `public`, commit it, print it, or include it in build arguments.
The Docker context excludes credential directories and JSON outside its build
allowlist. The production example remains placeholder-only and disabled.

After a separately approved deployment, use the existing release commands:

```sh
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" config --quiet
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" run --rm --no-deps -T --interactive=false app node dist/ops/check-production.js
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" --profile ops run --rm --no-deps db-init
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" up -d --no-build --wait app caddy
```

`check-production` validates Google key readability, RSA signing configuration,
issuer and HTTPS origin offline, without calling Google. `db-init` adds the
Google provisioning metadata index through existing Atlas initialization; it
neither seeds accounts nor converts customer progress. Existing Pass object-ID
and wallet-delivery unique indexes continue to enforce identity and outbox
uniqueness. Do not apply live initialization/migration as part of local testing.

### Protected flow and updates

- `GET /join/:slug/wallet` requires the verified browser handoff. Google is the
  Android action; Apple is the iOS action with a Google alternative.
- `POST /join/:slug/google` requires the two opaque cookies, merchant-bound CSRF,
  unexpired handoff, genuine consumed `TWILIO_VERIFY` evidence and current merchant
  eligibility. Browser-supplied customer/phone/object IDs are rejected.
- The save button requests a private JSON save URL and then navigates to Google;
  forms remain restricted to this origin by CSP. Without JavaScript, an explicit
  save-link page is shown. Neither path automatically saves a pass.
- The worker creates or patches the merchant/program LoyaltyClass and the stable
  membership LoyaltyObject. The request waits up to 15 seconds; if Google is slow,
  the durable job continues and the user can retry within the verified handoff
  without another OTP. Signed save JWTs reference only the existing object ID and
  allow `BASE_URL`'s origin. They are never stored, logged or shared-cached.
- `GET /card/:token/google` cannot issue real passes; knowing a QR/card token is
  insufficient. Mock previews remain previews. Mock-approved OTP never authorizes
  real Google issuance.
- `/assets/google/merchants/:id/logo.png` and `/hero.png` are public HTTPS branding
  assets, independent of customer progress, QR tokens and membership data. Google
  can fetch them without cookies. External arbitrary image URLs are not proxied.
- Purchases, refunds/voids, program publication/assignment, service status and card
  design publication use the existing transactional outbox. Google uses REST;
  Apple keeps APNs and authenticated Wallet protocol callbacks. Revisions and
  leases fence acknowledgements; each retry reads current loyalty state.
- Object creation, generating a JWT, or opening it is **not proof of saving**.
  No saved-state badge is invented. Scanning/saving awards no progress.

### Android Demo Mode checklist (manual, after deployment)

1. In Google Pay & Wallet Console, select issuer `3388000000023264826`, open
   Google Wallet API → **Manage → Set up test accounts**. Add the Android user's
   Google Account email (one per line) and choose **Update testers**.
   Console UI names can vary; Admin/Developer issuer accounts are also eligible
   in Demo Mode. This does not grant that person Fidelity staff access.
2. On Android signed into that Google account, open the merchant's enrollment
   URL, enter an owned number, and complete genuine SMS verification. Automated
   tests never send SMS; this manual verification uses the configured Twilio service.
3. Check the merchant, member name, tier, 15% starting discount, qualifying
   purchase count and next-tier progress. Tap the official Add to Google Wallet
   button and complete Google's save UI. `[TEST ONLY]` in Demo Mode is expected.
4. Retry from the same verified browser and confirm the same object/card is used.
   Test Arabic/RTL, desktop alternatives and the unchanged iPhone Apple action.
5. Scan the Google QR in the correct merchant dashboard. Lookup alone must not
   change progress. Confirm the externally applied discount once; check one
   qualifying purchase, tier/discount for the next visit, and asynchronous updates
   in both providers. Replayed confirmation must not add a second purchase.
6. Verify a different merchant rejects the QR. Check void/refund and branding or
   published-tier changes update the existing pass without changing its QR/identity.

For public issuance, complete the Business Profile in Google Pay & Wallet
Console, create/test a class and object, and use **Google Wallet API → Request
publishing access** when available. Google reviews issuer publishing access;
Developer authorization alone does not leave Demo Mode. Google's current guide
says screenshots are no longer required to submit the request. Publishing access
and class review are Google-controlled; the app does not mark a class APPROVED.

Official references:

- https://developers.google.com/wallet/retail/loyalty-cards/web
- https://developers.google.com/wallet/retail/loyalty-cards/resources/brand-guidelines
- https://developers.google.com/wallet/retail/loyalty-cards/test-and-go-live/request-publishing-access

Focused offline/isolated verification:

```sh
pnpm typecheck
pnpm build
pnpm exec tsx scripts/test-wallet-enrollment.ts google-wallet.test.ts wallet-enrollment.test.ts
```

The helper uses a disposable Atlas `_test` database, never a local database, and
only synthetic providers/credentials. It must not be pointed at live customer
collections. No implementation test requests publishing access or changes real
Google resources.

### Google Wallet implementation files

- Configuration/deployment: `src/config.ts`, `src/ops/production-config.ts`,
  `src/ops/check-production.ts`, `.env.example`, `.env.production.example`,
  `compose.production.yml`, `.gitignore`, `.dockerignore`, and this runbook.
- Wallet/persistence: `src/wallet/google.ts`, `src/wallet/googleSync.ts`,
  `src/wallet/googleProvisioning.ts`, `src/wallet/payload.ts`,
  `src/wallet/update.ts`, `src/render/card.ts`, and `src/db/mongo.ts`.
  The Mongo adapter also recognizes its wrapped duplicate-key error when
  `createMany(skipDuplicates)` persists cached image bytes after a restart.
- Routes/views/assets: `src/application.ts`, `src/routes/join.ts`,
  `src/routes/card.ts`, `src/routes/googleAssets.ts`,
  `src/views/enrollmentWallet.ts`, `src/views/wallet.ts`,
  `public/google-wallet.js`, `public/enrollment.css`, and Google's unmodified
  `public/add-to-google-wallet-en.svg` / `public/add-to-google-wallet-ar.svg`.
- Focused tests: `tests/unit/google.test.ts`, `tests/unit/production.test.ts`,
  `tests/unit/mongo-asset-duplicates.test.ts`, and
  `tests/integration/google-wallet.test.ts`.

### Google Wallet validation handoff — December 26, 2026

Completed locally: TypeScript build/typecheck, focused lint/format checks,
28 focused unit checks (including cached-image duplicate-key regression), all
five Google Wallet scenarios together in a disposable Atlas database, three
Apple enrollment/signing/callback regression scenarios, and six Android/Arabic
layout and save-navigation checks with intercepted Google navigation. All SMS
and Google provider responses in automated tests were simulated. No real Google
resources or live customer records were used or changed, and no SMS was sent.

The five Google integration scenarios cover genuine-adapter approval and
concurrent retries/recovery, missing/pending/expired/mock/cross-merchant rejection,
shared-program merchant isolation plus scanner confirmation/reversal/inactive
state, transient provider failures with newer revisions, and disabled-provider
behavior. Each isolated Atlas test database was cleaned up by its test helper.

Still manual: configure the private JSON path, validate the actual credential
file under the non-root runtime user, confirm issuer/API authorization, add an
Android tester, deploy separately when approved, and perform a real Demo Mode
save/update check. This implementation has not been deployed or enabled in the
running production application. Keep the feature flag false until setup is ready.
