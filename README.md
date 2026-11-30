# Party Planner

Plan an event that runs as several **sessions with limited seats** (e.g. a dinner
for 6, held on several evenings). Friends join with a shared link, rank the dates
they like, a fair draw hands out the seats, and afterwards people book free seats
and confirm waitlist offers. Mobile first, in English, German, Swiss German,
French and Italian. See [PLAN.md](PLAN.md) for the full design.

## How it works

1. **You** create an event, add dates and send the invitation link.
2. **Guests** sign up with just a name and get a personal link. They put the
   dates they can attend in order; dates below the “only if needed” line are
   used only if it helps. Everyone sees everyone's choices live.
3. **At the deadline** a line-up is proposed automatically: everyone gets one
   date before anyone gets a second, favourites first, dates with too few
   people are dropped. You review it, move people, then publish.
4. **Afterwards** guests book free seats or join waitlists. When a seat frees
   up, the next person gets a push notification and has 24 h to confirm.

You can also add guests yourself (for people without the app), reserve seats
for them and answer offers on their behalf, and give co-hosts their own link.

## Deploy (Docker + Traefik + traefik-forward-auth)

Requirements: Docker with Compose, a running Traefik (v2.x or v3.x, both
tested) with TLS on its HTTPS entrypoint, and
[traefik-forward-auth](https://github.com/thomseddon/traefik-forward-auth)
as a Traefik middleware.

The compose file uses the same label style as your other services, e.g.

```yaml
- "traefik.http.routers.mealie.entrypoints=https"
- "traefik.http.routers.mealie.middlewares=traefik-forward-auth@docker"
```

and adds no TLS labels: TLS comes from the `https` entrypoint. If your
entrypoint does not terminate TLS itself, see the comment at the top of
`docker-compose.yml`.

### 1. Check your forward-auth middleware

The organizer area relies on the middleware passing your email in the
`X-Forwarded-User` header. Where the `traefik-forward-auth` middleware is
defined (usually labels on the traefik-forward-auth container), it must
contain `authResponseHeaders`:

```yaml
- "traefik.http.middlewares.traefik-forward-auth.forwardauth.address=http://traefik-forward-auth:4181"
- "traefik.http.middlewares.traefik-forward-auth.forwardauth.authResponseHeaders=X-Forwarded-User"
```

Without it the app never learns who you are and the organizer area answers
“forbidden”.

If traefik-forward-auth runs in its default mode, its login callback is
`/_oauth` on the same host; the compose file already routes that path through
the middleware. In *auth host* mode (`AUTH_HOST`), nothing extra is needed.

### 2. Configure

```sh
git clone https://github.com/mkx/party-planner.git
cd party-planner
cp .env.example .env
```

Edit `.env`:

| Variable | Meaning |
|---|---|
| `PARTY_HOST` | Hostname, e.g. `party.mkrx.de` (DNS must point to your server) |
| `TRAEFIK_NETWORK` | Docker network shared with Traefik (must exist). Find it with `docker inspect <traefik container> --format '{{json .NetworkSettings.Networks}}'` |
| `TRAEFIK_ENTRYPOINT` | HTTPS entrypoint, default `https` |
| `TRAEFIK_AUTH_MIDDLEWARE` | Forward-auth middleware, default `traefik-forward-auth@docker` |
| `OWNER_EMAIL` | The email forward-auth reports for you — the only organizer |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Push notification keys (next step) |

**Several domains** (like `Host(`a`, `b`)` on your other services): use one
domain per event link you share. Personal links and notification settings are
stored per domain on each phone, so mixing domains for the same guests means
they'd set things up twice. If you still want more, change both `rule=` lines
in `docker-compose.yml`, e.g. `(Host(`party.mkrx.de`) || Host(`fest.mkrx.de`))`
— this form works on Traefik v2 and v3.

### 3. Create push notification keys (once)

```sh
docker compose build
docker compose run --rm --no-deps party npx web-push generate-vapid-keys
```

Copy both keys into `.env`. Keep them: new keys invalidate every existing
notification subscription. Without keys the app works, just without pushes.

### 4. Start

```sh
docker compose up -d
docker compose logs -f party
```

Open `https://<PARTY_HOST>/admin`, log in through your OAuth provider and
create the first event.

### Routing

| Path | Access |
|---|---|
| `/admin`, `/api/admin/*`, `/_oauth` | Through your forward-auth middleware; app checks `X-Forwarded-User == OWNER_EMAIL` |
| everything else | Public: guest pages, join links, co-host pages, static files |

Every router removes a client-supplied `X-Forwarded-User` before forward-auth
sets the real one, so the header cannot be forged. The app container publishes
no port, runs as an unprivileged user on a read-only filesystem, and only writes
to the `party-data` volume.

## Data, backups, updates

- Everything is in one SQLite file in the `party-data` volume (`/data/party.db`).
- A backup is written every day to `/data/backups/party-YYYY-MM-DD.db`; the
  last 7 are kept. Copy them off the server now and then:
  `docker compose cp party:/data/backups ./backups`
- An event is deleted automatically 90 days after its last date
  (`RETENTION_DAYS`).
- Update: `git pull && docker compose up -d --build`.

## Links and secrets

- Invitation, guest and co-host links carry their secret after `#`, so it is
  never sent to the server in the URL and never appears in Traefik or app logs.
- If an invitation link leaks, create a new one on the event page; people who
  already joined are not affected.
- Guest and co-host secrets are stored only as hashes. A lost guest link can be
  replaced by an organizer (“Create new personal link”).

## Notifications on phones

- **Android / desktop:** tap “Turn on notifications” on the page.
- **iPhone (iOS 16.4+):** open the personal link in Safari, tap Share →
  “Add to Home Screen”, open the app from the home screen and turn on
  notifications there. Do this from the *personal* page so the app opens it.

## Development

Node ≥ 22.18 runs the TypeScript sources directly — no build step.

```sh
npm install
npm test            # unit, API and translation tests
npm run typecheck
OWNER_EMAIL=me@example.ch npm start   # http://localhost:3000
```

Locally there is no forward-auth, so send the header yourself, e.g. with a
browser extension that sets `X-Forwarded-User: me@example.ch`.
