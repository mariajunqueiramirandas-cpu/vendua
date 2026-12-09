# Deploying Venduá on Dokploy

One `docker-compose.yml` at the repo root runs the whole platform: Postgres,
the Core API (with the Control Plane), the storefront **edge** that serves every store from
immutable releases and proxies the reserved API prefixes to Core, and a one-shot **publish**
that turns each deploy's storefront builds into releases. Traefik (which Dokploy manages)
terminates TLS and maps domains.

## 1. Create the service

Dokploy → **Compose** → point at this repo → compose file path
`docker-compose.yml`. Dokploy builds every service from its Dockerfile.

## 2. Set environment variables

Copy `.env.example` into the service's environment and fill it in:

| Variable                                         | Purpose                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                              | Postgres superuser (migrations run as it)                                 |
| `VENDUA_APP_DB_PASSWORD`                         | `vendua_app` app role — rotated on migrate                                |
| `SESSION_SECRET`                                 | signs `vst.*` session tokens — required, stable across restarts           |
| `CONTROL_SECRET`                                 | staff login key for the CRM at `/control/` — keep distinct                |
| `SEED_DEMO`                                      | `1` creates the quero-pudim store if missing; `0` (default) = off         |
| `SEED_OWNER_NAME` / `_PHONE` / `_EMAIL`          | that store's admin owner when the seed creates it (fake if unset)         |
| `VENDUA_ALLOW_RESET`                             | `1` = the CRM can wipe the instance (test instances only, below)          |
| `SEED_DOMAINS`                                   | `slug:public-domain` per storefront — registers real domains              |
| `VENDUA_PROXY_HOPS`                              | XFF trusted suffix length — `1` for the Traefik→edge/nginx chain          |
| `VENDUA_EDGE_SECRET`                             | the edge's key for Core's `/edge/v1/resolve` — required                   |
| `VENDUA_SYNC_SECRET`                             | domains-sync's key for Core's `/sync/v1` (own domains)                    |
| `DOMAINS_SYNC_DENY`                              | admin, CRM and site hosts domains-sync must never route                   |
| `VENDUA_SITE_ROUTINE_URL` / `_TOKEN`             | the site builder's Claude Code routine ([setup](site-builder.md))         |
| `VENDUA_GITHUB_REPO` / `_TOKEN`                  | the site builder merges PRs and reads the merged design                   |
| `VENDUA_GITHUB_WEBHOOK_SECRET`                   | verifies GitHub's webhook at `/control/v1/github/webhook`                 |
| `VENDUA_EDGE_IPV4` / `VENDUA_EDGE_IPV6`          | the VPS's public addresses, written into hosted zones                     |
| `CLOUDFLARE_API_TOKEN` / `_ACCOUNT_ID`           | Cloudflare hosts delegated and included domains (Zone+DNS Edit)           |
| `OPENPROVIDER_USERNAME` / `_PASSWORD`            | the Openprovider API user that registers Pangolim's `.com.br`             |
| `OPENPROVIDER_CONTACT_HANDLE`                    | Venduá's Openprovider contact: admin/tech/billing of each domain          |
| `OPENPROVIDER_PROVIDER_NAME`                     | the provider name owners pick at registro.br (conflict steps)             |
| `VENDUA_ARTIFACTS`                               | release store: unset = the `artifacts` volume; `s3://bucket/pfx`          |
| `VENDUA_PUBLISH_SECRET`                          | CI's storefront publish key ([zero-downtime](zero-downtime.md))           |
| `S3_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY`        | with an `s3://` store: R2/MinIO credentials                               |
| `S3_ENDPOINT` / `S3_REGION`                      | with an `s3://` store: the endpoint (R2: account URL), region             |
| `VENDUA_BACKUP_S3_URI`                           | Postgres backups: `s3://<backup-bucket>/postgres` ([backups](backups.md)) |
| `BACKUP_S3_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY` | backup bucket credentials (separate token recommended)                    |
| `BACKUP_S3_ENDPOINT` / `BACKUP_S3_REGION`        | backup bucket endpoint (R2: account URL), region (`auto`)                 |
| `VENDUA_PROBES`                                  | `1` (default) = synthetic probes verify deployments and alert             |
| `VENDUA_PROBE_ORIGIN`                            | unset = probe `https://<host>`; `http://edge:8080` = edge only            |
| `GIT_COMMIT`                                     | optional: the commit releases record (else `unknown`)                     |
| `VENDUA_ADMIN_HOST`                              | the merchant admin's own domain, e.g. `painel.example.com`                |
| `VENDUA_STORE_DOMAIN`                            | stores live at `<slug>.<domain>` — the admin's store links                |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`         | web push (`npx web-push generate-vapid-keys`); boot logs if bad           |
| `APNS_KEY_P8` / `_KEY_ID` / `_TEAM_ID`           | the app's iOS alerts (APNs auth key); `APNS_TOPIC` = bundle id            |
| `FCM_SERVICE_ACCOUNT_JSON`                       | the app's Android alerts (Firebase service account JSON)                  |
| `VENDUA_ADMIN_MIN_NATIVE`                        | oldest app shell served; older ones get the store-update screen           |
| `VENDUA_IOS_APP_IDS`                             | Universal Links: `<TEAMID>.br.com.vendua.painel`                          |
| `VENDUA_ANDROID_CERT_SHA256`                     | App Links: the Play app signing key's SHA-256                             |
| `VENDUA_REVIEW_LOGIN`                            | App Review's sign-in, `<phone>:<code>` (demo stores only)                 |
| `VENDUA_SUPPORT_WHATSAPP`                        | Ajuda's "chamar no WhatsApp" number (digits; optional)                    |
| `RESEND_API_KEY`                                 | email driver — sending + fetching received bodies                         |
| `RESEND_WEBHOOK_SECRET`                          | svix signing secret of the inbound webhook (see below)                    |
| `MONID_API_KEY`                                  | monid.ai enrichment tools (unset → hidden from the agent)                 |
| `GOOGLE_CALENDAR_SERVICE_ACCOUNT_JSON_B64`       | service-account key, base64'd — meeting → gcal sync (optional)            |
| `GOOGLE_CALENDAR_ID`                             | target calendar id for the gcal sync                                      |
| `DAILY_API_KEY`                                  | daily.co per-meeting video rooms (unset → static roomUrl)                 |
| `IG_SIDECAR_SECRET`                              | Instagram DMs — Core↔ig-sidecar shared secret (see below)                 |
| `IG_PROXY`                                       | static residential proxy for the ig-sidecar (recommended)                 |
| `TELEGRAM_BOT_TOKEN`                             | the team's Telegram bot — see [telegram.md](telegram.md)                  |
| `MP_CLIENT_ID` / `MP_CLIENT_SECRET`              | Venduá's Mercado Pago application — stores connect by OAuth               |
| `MP_WEBHOOK_SECRET`                              | the application's webhook signing secret (x-signature)                    |
| `MP_PLATFORM_ACCESS_TOKEN`                       | Venduá's own MP account — plan billing (assinatura + Pix)                 |
| `MP_PUBLIC_KEY`                                  | optional: card-form fallback key; MercadoPago.js in the admin             |
| `VENDUA_SIGNUP_ACCESS_CODE`                      | signup without MP; staff mark the plan invoices paid (≥ 12 chars)         |
| `VENDUA_SECRETS_KEY`                             | seals stores' MP tokens at rest (falls back to SESSION_SECRET)            |
| `WA_MAX_SESSIONS`                                | stores' WhatsApp sockets one `wa-gateway` holds (default 300)             |
| `WA_MIN_SEND_GAP_MS` / `WA_MAX_PER_HOUR`         | per-store pacing of shopper messages (1500 ms, 200/h)                     |

Generate secrets with `openssl rand -hex 32`.

Mercado Pago: create the application at developers.mercadopago.com.br as **Checkout
Transparente** (card and Pix happen on our pages, never a redirect; stores connect by OAuth), set its redirect URL to `https://<VENDUA_ADMIN_HOST>/admin/v1/payments/mercadopago/callback`
and its webhook URL to `https://<VENDUA_ADMIN_HOST>/admin/v1/hooks/mercadopago?t=platform`
(events: payments, subscriptions). Store payments carry their own notification URL. Leave PKCE
off (Core's OAuth sends no `code_verifier`). The in-page card form runs under each store's
own `public_key` from OAuth, so its tokens are charged on that store's own token. `MP_PUBLIC_KEY`
(the application's production public key) is the fallback for a store whose OAuth answer
carried no key, and the key the admin starts MercadoPago.js with on the plan's payment screens
(its device fingerprint goes with the plan's Pix; without it the admin loads MP's security script). Without
`MP_CLIENT_ID`/`MP_CLIENT_SECRET` stores keep the offline methods (static Pix, cash, card on
delivery) and the admin says online payments aren't available; without
`MP_PLATFORM_ACCESS_TOKEN` self-serve signup stays closed, except to whoever has
`VENDUA_SIGNUP_ACCESS_CODE` (`openssl rand -hex 16`): typed at the last signup step, it creates
the store and its first plan invoice without Mercado Pago. The store stays closed until the team
marks that invoice paid in the CRM (Lojas → the store → marcar como pago); each renewal invoice
shows up there the same way. Unset it once plan billing is live. Never set
`VENDUA_PAYMENTS_DRIVER=fake` outside dev/CI (Core ignores it in production).

Rotating `VENDUA_SECRETS_KEY` makes every stored MP token unreadable: the stores show as
disconnected and their owners are asked to reconnect. Setting it for the first time is safe:
tokens sealed under the SESSION_SECRET-derived key still open (and are resealed on refresh).
Core warns at boot in production while it's unset.

## 3. Attach domains

In Dokploy, assign a domain to each web service (port 80):

- `site` → marketing domain (e.g. `vendua.example.com`)
- `core` → **internal only**; no domain. The storefront edge proxies
  `/storefront/v1`, `/checkout/v1`, and `/v1` to it.
- `crm` → the staff CRM domain (e.g. `crm.example.com`) — proxies
  `/control`, `/agendar` and `/book/v1` to `core`. Log in with
  `CONTROL_SECRET`. Don't put the domain
  directly on `core`: that removes one trusted proxy hop and the login
  rate limiter's client-IP math (`VENDUA_PROXY_HOPS=1` assumes the
  Traefik→nginx→core chain) collapses every staff IP into one bucket.
- `admin` → the merchant admin's own domain (e.g. `painel.example.com`), the
  same value as `VENDUA_ADMIN_HOST`. It proxies `/admin` (app, API, live
  stream) and `/v1/media` to `core`, and `/` redirects to `/admin/`. Store
  domains don't serve the admin: a storefront's third-party scripts share the
  store's origin and could otherwise act with the merchant's cookie. With
  `VENDUA_ADMIN_HOST` set, Core also refuses `/admin` on any other host and
  sends old `/admin` bookmarks to the admin domain. One domain serves every
  store; a person in several stores picks one after signing in.
  A subdomain of the store domain works (e.g. `painel.vendua.com.br` beside
  `<slug>.vendua.com.br`): the cookie is host-only, and cross-origin calls fail
  the Origin check. Keep that label out of store slugs — the Phase 4
  provisioner must reserve it.

- `edge` → **nothing in the Domains UI** for the stores themselves. Dokploy's form rejects
  `*.vendua.com.br`, so the wildcard route is Traefik labels on the service in
  `docker-compose.yml` (`HostRegexp`, priority 1, on `dokploy-network`) — redeploy the compose
  and it's live. One process serves every store: for each host the edge asks Core which store
  and which release it is (`/edge/v1/resolve`, cached 30 s and served stale while Core is down),
  serves that release's files from the artifact store and injects the store's state and live
  design into the page; unknown hosts get the "loja não encontrada" 404. Exact hosts in the
  Domains UI (`admin`, `crm`, `site`) outrank the wildcard. TLS: the router takes the wildcard
  certificate from the `cloudflare` DNS-01 resolver on Dokploy's Traefik
  ([Wildcard certificate](#wildcard-certificate)); without that resolver Traefik serves its
  default certificate. Keep `*.vendua.com.br` **DNS only** in
  Cloudflare: proxied, Core sees Cloudflare's IPs as every client (one shared rate-limit bucket)
  and stores' own domains that CNAME to `<slug>.vendua.com.br` land on Cloudflare, which has no
  zone or certificate for them. DNS: one wildcard record `*.vendua.com.br` → the VPS; new
  stores need nothing else. A store's own domain (`pudim.com.br`) needs no Domains UI step either:
  `domains-sync` routes it ([Own domains](#own-domains)).

Store links (share, QR, "ver loja") always use the store's **primary** domain
row, then any public row, then `<slug>.<VENDUA_STORE_DOMAIN>` — never a URL
guessed from the slug alone.

Then set `SEED_DOMAINS` to match, e.g.
`quero-pudim:pudim.example.com` — tenant routing is
Host-header based, so each storefront's public domain must exist in the
`domains` table. Seed runs on boot when `SEED_DEMO=1` (off by default). In production it
only adds: it creates the store (with `SEED_OWNER_*` as its owner) when the slug is free, and an
existing store keeps its domains, settings, catalog and owners — it only gains `SEED_DOMAINS`
hosts it lacks (never a second primary). To add a domain later:

```sql
insert into domains (host, tenant_id)
  select 'pudim.example.com', id from tenants where slug = 'quero-pudim';
-- make it the address every admin link uses (one primary per store)
update domains set is_primary = (host = 'pudim.example.com')
  where tenant_id = (select id from tenants where slug = 'quero-pudim');
```

(Exec into the `db` container or use Dokploy's database console.)

### Wildcard certificate

Once, before the `*` record goes DNS only:

1. A Cloudflare API token with **Zone → DNS → Edit** and **Zone → Zone → Read** on
   `vendua.com.br`.
2. Dokploy's Traefik config (`traefik.yml`), beside the existing `letsencrypt` resolver:

   ```yaml
   certificatesResolvers:
     cloudflare:
       acme:
         email: suporte@vendua.com.br
         storage: /etc/dokploy/traefik/dynamic/acme-cf.json
         dnsChallenge:
           provider: cloudflare
   ```

   and `CF_DNS_API_TOKEN=<token>` in Traefik's environment. Reload Traefik.

3. Deploy; the `edge` router's labels ask that resolver for `vendua.com.br` + `*.vendua.com.br`.
   Check from the VPS:
   `echo | openssl s_client -connect 127.0.0.1:443 -servername x.vendua.com.br 2>/dev/null | openssl x509 -noout -issuer -ext subjectAltName`
   shows a Let's Encrypt issuer and `DNS:*.vendua.com.br` among the names (the subject carries
   only the apex). Then set the `*` record to DNS only.
4. Optional. A store that had its own certificate before keeps it: Traefik serves an exact SNI
   match before the wildcard, loads every certificate in `acme.json` (on the host, untouched by a
   compose redeploy) and renews each one whether or not a router still asks for it. Those stores
   stay on valid HTTPS; only new ones use the wildcard. To move them over too, remove any
   `<slug>.vendua.com.br` entry from the Domains UI (or its router asks again), then from the VPS:
   `docker exec <domains-sync container> bun src/prune-acme.ts` lists them (`painel.`/`crm.` in
   `DOMAINS_SYNC_DENY`, the apex and other domains stay). Traefik rewrites `acme.json` from memory
   and would put them back, so stop it around the write (a few seconds of downtime):
   `docker stop dokploy-traefik`, the same command with `--write` (it keeps
   `acme.json.bak-<time>`), `docker start dokploy-traefik`.

### Own domains

Pangolim stores get their own domain with no staff step ([ADR 0038](../adr/0038-included-domains.md)).
In the admin (Conta → Domínio próprio) the owner either connects a domain they have, with a CNAME
(or A records) to `<slug>.<VENDUA_STORE_DOMAIN>` plus a TXT `_vendua.<host>`, or by pointing its
nameservers at a Cloudflare zone Venduá hosts; or has Venduá register a `.com.br` in the store's
name (placed at the plan's first payment). Core checks DNS every 15 minutes. Once it verifies,
**domains-sync** writes a Traefik router for the host (and its `www.`/root alias) into
`/etc/dokploy/traefik/dynamic/vendua-custom-domains.yml`, Traefik gets a Let's Encrypt certificate
over HTTP-01, and Core's job probes `https://<host>` and switches the host on. A live domain that
stops pointing at Venduá goes under repair (links move to the platform host); a store that loses
the plan's domain gets a redirect to its platform host.

Setup, once:

1. `VENDUA_SYNC_SECRET` (`openssl rand -hex 32`) on the compose; `DOMAINS_SYNC_DENY` = the admin,
   CRM and site hosts. `TRAEFIK_DYNAMIC_DIR` only if Dokploy's dynamic directory isn't
   `/etc/dokploy/traefik/dynamic` (`docker inspect dokploy-traefik` shows the mount). Redeploy;
   `domains-sync` logs each write.
2. `VENDUA_EDGE_IPV4` (and `VENDUA_EDGE_IPV6` if the VPS has one) = the addresses
   `*.<VENDUA_STORE_DOMAIN>` resolves to. Owners with A records point at the IPv4, so keep it stable
   (a floating IP).
3. Cloudflare: an API token with **Zone → Zone → Edit** and **Zone → DNS → Edit** on the account's
   zones (plus account-level zone creation), and the account id. Records are written DNS-only.
4. Openprovider: membership with prepaid balance, an API user, and a contact handle for Venduá
   (admin/tech/billing of every domain). Do one real `.com.br` registration through the API first
   and fill `OPENPROVIDER_PROVIDER_NAME` with the provider name shown at registro.br.

Without Cloudflare + IPv4 only the CNAME method is offered; without Openprovider nothing is sold.
The probe goes to `https://<host>` from the Core container: if the VPS can't reach its own public
IP, the host stays "ativando" and a `domain.tls_stuck` event arrives after an hour; CRM → Lojas →
the store → "ativar domínio" switches it on by hand after you open `https://<host>`.

Signup reserves the admin's label (`painel`) and the other platform names from store slugs.

## Inbound email (agent inbox)

Mail to `*@auto.<domain>` is received by Resend (the `auto.` domain's MX
points at Resend inbound) and pushed to Core:

1. Resend → **Webhooks** → add `https://<crm-domain>/control/v1/webhooks/email`,
   event `email.received`. The route lives under `/control`, so the `crm`
   nginx proxy reaches it.
2. Copy the webhook's signing secret (`whsec_…`) into `RESEND_WEBHOOK_SECRET`
   and redeploy — unsigned or unverifiable events get a 404.
3. `RESEND_API_KEY` must be set: the event carries metadata only, Core
   fetches the body via `GET /emails/receiving/{id}`.

`VENDUA_WEBHOOK_SECRET` is a separate shared secret for manual/relay posts
(`x-vendua-webhook` header) — unset, it's derived from `CONTROL_SECRET`.

## Instagram DMs (agent cold outreach)

The `ig-sidecar` service (`services/ig-sidecar`, Go on mautrix-meta's Instagram
client) holds the logged-in Instagram session; Core stores the credential in
`ig_auth_state` and pushes it back whenever the sidecar restarts empty.
This is Instagram's private web API, not the official Graph API — it can DM
people who never wrote first, and Instagram can challenge or restrict the account.

1. Set `IG_SIDECAR_SECRET` (one value — compose hands it to both services) and,
   ideally, `IG_PROXY` pointing at a static residential proxy in Brazil.
2. CRM → config → conexões → instagram → **usar sidecar**, then **entrar com
   usuário e senha**. That logs in as Instagram's Android app (the sidecar keeps the app's
   token with the cookies), so its checks work from a phone: 2FA codes, approvals and the
   letters CAPTCHA, shown as an image in the card. If the app login hits Google's reCAPTCHA or
   a step the card can't show, **entrar pelo site** retries as the website login. Meta's
   reCAPTCHA widget only reports a solve to a page on a Meta domain, so the card can't embed
   it: it hands staff a script to paste in an instagram.com tab's console (on a computer)
   that shows the CAPTCHA there, and the solved code is pasted back into the card.
   When Instagram requires verification in its app, open Instagram from the card and start
   a fresh login after verifying the account.
3. Estúdio → limites → **DMs frias no instagram / dia** caps agent first
   contacts account-wide (default 15; replies don't count). Start low on a
   young account.

A logged-out session shows up on the card as "reconectar conta" — log in again
there. The sidecar is AGPL-3.0 (its `LICENSE`); keep it a separate service.

## Voice-note transcription (stt)

The `stt` service ([ADR 0037](../adr/0037-self-hosted-stt.md), `services/stt`) transcribes
shoppers' voice notes for the Vendedor on this host's CPU, with Parakeet-TDT-0.6B-v3. No audio
goes to a third party and there is no per-minute charge.

1. Set `STT_SECRET`. It is one value, and compose hands it to both `core` and `stt`. Without it,
   the service idles and Core keeps using the cloud routes (or none).
2. Deploy. The first build downloads the 0.8 GB compiled model from this repo's GitHub Release
   (`stt-models-v*`), the build that fits the host's CPU, and caches it. The container needs
   about 1.5 GB at runtime.
3. Check the CRM, under IA → Voz. It shows whether the voice server is up and which model it
   runs, and it sets the order of the transcription routes. With no route saved, Core uses the
   voice server. Saving a list there picks another order or adds a cloud fallback. Keep
   "Venduá" first, because when a cloud route comes first the audio leaves the platform.

`STT_CPUS` (default 2) caps the cores it may use, so Core and Postgres keep theirs.
`STT_MODEL=parakeet-tdt-0.6b-v3-ptbr` builds the Brazilian Portuguese fine-tune instead: better
on spontaneous speech, worse on read speech (ADR 0037). If the image is built on another machine for a host without
AVX-512/AVX-VNNI, build with `--build-arg STT_REDUCE_RANGE=1`. If the release is missing a file,
the build downloads the 2.5 GB fp32 export and compiles it instead, which needs about 6 GB of RAM.

## Spoken replies (tts)

The `tts` service ([ADR 0048](../adr/0048-fspeech.md)) is fSpeech: pt-BR text-to-speech on this
host's CPU, with gradium's phonon-40m-pt and twelve Brazilian voices. It speaks the Vendedor's
audio replies (a shopper who sends a voice note hears one back, when the store turns that on),
the voice samples in the admin, and the kitchen and pickup screens' announcements. No text goes
to a third party and there is no per-character charge.

1. Set `TTS_SECRET`. It is one value, and the stack hands it to both `core` and `tts`. Without it
   the service idles: the Vendedor answers in text and the kitchen uses the device's voice.
2. Let this host pull the image. fSpeech is a private repo, so its CI publishes a private
   package, `ghcr.io/<owner>/fspeech` (`:main` and `:<sha>`). In Dokploy, under Registry, add
   `ghcr.io` with a GitHub user and a classic token with `read:packages` that can read that
   package, and pick it for this compose. `FSPEECH_IMAGE` pins another tag (an fSpeech commit,
   say). A deploy pulls `:main` again, so a new fSpeech goes out with the next Venduá deploy.
3. Deploy. The image carries its 70 MB model. At start the engine times each kernel set the CPU
   has (AVX2, AVX-512, AMX) on a short reply and keeps the fastest, a few seconds inside the
   healthcheck's `start_period`.
4. Check the CRM, under IA → Voz, "respostas em áudio": it shows whether the speech server is up,
   its model and how many voices the stores can pick. A store turns the replies on, and picks its
   voice, in the admin under Duá → Configurar → Respostas em áudio.

`TTS_CPUS` (default 2) caps its cores, and `TTS_VOICE` (default `manuela-lu`) is the voice of
stores that picked none. It needs little RAM: about 60 MB idle, plus a few MB per reply in flight.

## Stores' own WhatsApp (order updates to shoppers)

The `wa-gateway` service ([ADR 0026](../adr/0026-store-whatsapp-gateway.md)) runs from Core's
image with its own entrypoint and links each store's WhatsApp as a device (Baileys, the
WhatsApp Web protocol). It needs nothing of its own: it shares Core's database role,
`SESSION_SECRET` and `VENDUA_SECRETS_KEY` (the logins are sealed under them, so both services
must have the same values). It never migrates; it starts once `core` is healthy.

- A store links its number in the admin (WhatsApp → gerar código) and chooses which order steps
  message its shoppers. Staff see connects and drops in Telegram (`whatsapp.store`); a gateway
  that stops beating for 2 min while stores need it raises `channel.down` (`whatsapp_lojas`).
- Scale out by adding replicas: each claims stores by lease up to `WA_MAX_SESSIONS`. A deploy
  sends SIGTERM; the gateway closes its sockets (logins kept) and hands the leases back, so the
  new one reconnects every store within seconds. Messages wait in the queue meanwhile (they
  expire after 6 h).
- It is an unofficial client: WhatsApp can restrict a number that looks like spam. The gateway
  only sends order updates to people who ordered, paced per store, with SAIR to stop.

## Resetting a test instance

On a throwaway instance, set `VENDUA_ALLOW_RESET=1` (and `SEED_DEMO=1` to get quero-pudim back
each time) and redeploy. The CRM's **Config → visão geral** then shows **resetar instância**: type
`resetar` and Core restarts; on the way up its entrypoint drops and recreates the `vendua`
database, migrates and seeds before serving again. Everyone is signed out (staff sign in again
with `CONTROL_SECRET`). Storefront releases, Cloudflare zones and registered domains live outside
the database and stay. Only Core restarts: if WhatsApp acts up afterwards, restart the
`wa-gateway` service from Dokploy too. A request the restart doesn't act on within 15 minutes is
discarded, so it can't fire on a later deploy. Never set it on production.

## 4. Deploy

Boot order is handled by healthchecks: `db` healthy → `core` migrates
(+seeds with `SEED_DEMO=1`) → `publish` runs once `core` is healthy; the `edge` starts on its
own (it serves its last snapshot until Core answers).

Every deploy then ships the storefronts through the Control Plane
([ADR 0022](../adr/0022-control-plane-v0-and-edge.md)):

1. The shared Docker build stage builds every storefront; `publish` runs
   `vendua release publish --all`: each build gets a content-addressed release id, QA checks and
   a `storefront.manifest.json`, is uploaded to the artifact store (skipped when that release is
   already there) and registered with Core. An unchanged storefront hashes to the release it
   already has, so a redeploy changes nothing.
2. Core promotes each new release to every `auto` store on that bundle (`_template` serves
   every store without its own): a pointer flip the edge follows within 30 s.
3. A probe that sees the edge serve the new release marks the deployment live. One that never
   verifies (5 min) or keeps failing is rolled back to the previous release automatically, the
   store is pinned there and staff get an alert.

The CRM (Lojas → frota) and `vendua fleet` show it all and hold the levers: promote a release,
roll a store back, pin/unpin, "verificar agora", incidents, and new stores from a lead
("criar loja" on the lead). From a laptop:
`VENDUA_CORE_ORIGIN=https://<crm-domain> CONTROL_SECRET=… bunx vendua fleet status`.

Probes fetch `https://<store host>` from inside the `core` container. If the VPS can't reach its
own public IP (no hairpin NAT), set `VENDUA_PROBE_ORIGIN=http://edge:8080`: probes then go
through the edge with the store's Host header (DNS and TLS unchecked).

## Services

| Service      | Image                                                          | Exposed port   |
| ------------ | -------------------------------------------------------------- | -------------- |
| `db`         | postgres:16-alpine                                             | internal only  |
| `core`       | `packages/core/Dockerfile` (Bun)                               | 8787, internal |
| `edge`       | `packages/edge/Dockerfile` (Bun) — every store                 | 8080           |
| `publish`    | `storefronts/Dockerfile` `target: publish` — one-shot          | none           |
| `crm`        | `apps/control/Dockerfile` (nginx + conf baked in)              | 80             |
| `admin`      | `apps/admin/Dockerfile` (nginx + conf baked in)                | 80             |
| `site`       | `storefronts/Dockerfile` `target: site` (SvelteKit→nginx)      | 80             |
| `ig-sidecar` | `services/ig-sidecar/Dockerfile` (Go)                          | 8790, internal |
| `wa-gateway` | `packages/core/Dockerfile`, entrypoint `src/wa-gateway.ts`     | 8791, internal |
| `stt`        | `services/stt/Dockerfile` (Python, ONNX Runtime)               | 8792, internal |
| `tts`        | `ghcr.io/<owner>/fspeech` (private fSpeech repo; C++ + Python) | 8793, internal |

`site` and `publish` share the storefronts Dockerfile's install stage, so a deploy runs one
`bun install` for both (compose/bake dedupe the shared stage). The Dockerfiles collect every
workspace's `package.json` from the root's `workspaces` globs, so a storefront change never
rebuilds Core.

Adding a storefront with its own bundle = its folder under `storefronts/`; the next publish
ships it, and the store whose tenant it names (`package.json` `vendua.tenant`) moves to it. No
Dockerfile line, no compose service and no Dokploy domain.

## Without downtime

This compose install rebuilds every image on the VPS and restarts each changed container, so a
deploy takes things offline for a while. [zero-downtime.md](zero-downtime.md) moves it to CI
(storefronts published to R2, images on GHCR) and to `docker-stack.yml`, a Swarm stack that
swaps each service start-first ([ADR 0041](../adr/0041-zero-downtime-deploys.md)).
