# Party Planner — Plan

## Concept
A **series** is one kind of event run as several **sessions** with limited seats
(default 6). Guests rank sessions; a fair allocation hands out seats; afterwards
guests book free seats and confirm waitlist offers. A one-off party is a series
with one session and no cap.

## Hosting & access
- One `app` container (Node 22 / TypeScript, built-in SQLite), behind the
  existing **Traefik** as a service block pasted into the parent
  docker-compose.yml (`compose-snippet.yml`), no published port.
- **Owner**: traefik-forward-auth on `/new`, `/admin/*`, `/api/admin/*`;
  `X-Forwarded-User` must equal `OWNER_EMAIL`. Only the owner creates series.
- **Co-hosts**: secret link per series `/h#<secret>` (bypasses OAuth); manage
  that series only.
- **Guests**: join link `/e/<series>#<join-secret>` → private link
  `/g#<guest-secret>`. Public routers strip `X-Forwarded-User`.
- Secrets: 128-bit random, always after `#` so they never reach server logs;
  the page sends them as `X-Guest-Token` / `X-Cohost-Token` headers.
  Guest and co-host secrets are stored hashed; the join secret is stored
  readable so organizers can re-copy the link. Join link can be regenerated.
- Every write needs the `X-Party-Planner: 1` header (CSRF protection).

## Guests
- Self sign-up with a name, or **added manually by an organizer**:
  - reserved seats (placed before allocation), and/or
  - preferences entered by the organizer.
  - Offers for manual guests go to organizers; organizer can share the
    guest's private link to hand the entry over.
- **Ranking**: guest orders the sessions they can attend; an
  **"only if needed" divider** splits really-want (above) from would-accept
  (below). Unranked = can't come. Plus desired number of sessions (≤ series max).
- Optional soft wish: "I'd like to be with X".
- Everything (rankings, counts) visible live to all guests.

## Allocation (at preference deadline)
1. Reserved seats first.
2. Rounds: in round n every guest wanting ≥ n sessions tries to get one more.
   Within a round: deferred acceptance — guests propose down their ranking
   (above-divider first); a full session keeps candidates by priority:
   fewer seats so far → above-divider → higher rank → soft wish met → seeded random.
3. Sessions below minimum-to-run are dropped one by one (weakest first) and
   allocation re-runs.
4. Unplaced wishes → waitlists of ranked sessions, in the same priority order.
5. Organizer reviews (move people, re-run with new seed, restore session),
   then publishes.

## Fixing single dates early (live line-up)
- During the preference round a proposal is recalculated with every change
  and shown to organizers with a verdict per date:
  - stable (full): full, same people under every draw (8 draws), and
    nobody seated there could still get a higher-ranked undecided date
    (one that is below the minimum so far, or that they get in some draw);
  - stable (uncontested): at/above the minimum, not full, same conditions;
  - otherwise the reasons: too few so far / depends on the draw /
    "Eve would rather go on Fri 19 Feb, which isn't decided yet".
- "Fix this date" makes its seats final (guests notified), people who
  wanted it go on its waitlist; the other dates stay open. "Fix anyway"
  for unstable dates (with the reasons as warning); "Re-open" undoes it.
- Organizers get a push once per line-up when a date becomes stable.
- Fixed dates count towards each guest's number of dates in the remaining
  allocation; booking, waitlist offers and the bring list work on them
  right away. At the deadline the remaining dates go through review and
  publish as before; under review a single date can be published alone.
- Guests: a fixed seat shows as "Your date"; sign-up and the simple pick
  offer only open dates; fixed dates are listed with waitlist/booking.

## Open phase
- Guests book free seats (≤ max), join waitlists, leave sessions.
- Freed seat → **offer** to first waitlisted guest, must be confirmed:
  24h window, if session < 48h away: half the remaining time, min 2h.
  Decline → off that waitlist; no answer → back of the waitlist.
  Skip guests who reached their max. Organizers can assign directly.
- Late guests can join; organizers can add sessions anytime.

## Notifications (web push only, PWA)
- Organizers: sign-ups/ranking changes (bundled), allocation ready,
  cancellations, offers for manual guests, expired offers.
- Guests: deadline reminder (~2 days), published line-up, seat offer
  (+ reminder 2h before expiry), session cancelled, day-before reminder + .ics.

## Messages to guests
- Organizers (owner and co-hosts) write a short message (≤ 500 chars) to
  all guests, everyone with a seat on a date, or chosen guests
  (“please bring a dessert”). Pushed right away in each guest's language;
  also shown on the guest's page, so guests without notifications and
  manually added guests see it. Per-guest delivery result and history.
- Guest list marks guests with notifications on (🔔).
- “Send test notification” for every role once notifications are on.

## Phase 2: who brings what
- Organizers keep a template list per event (dessert, wine …); every date
  gets its own copy, also dates added later. New template items reach all
  upcoming dates; removing one keeps copies someone already claimed.
- Per date, organizers add/remove items and put guests down for items
  (e.g. for manually added guests). Line-up shows "n of m covered".
- Guests with a confirmed seat claim items with one tap ("I'll bring it"),
  several people per item, with an optional note ("tiramisu"), and add
  their own items. Giving up a seat releases their claims for that date.
- Shown under "Your date" in the simple view and in each date in the full
  view. Day-before reminder: "… – you're bringing: Dessert, Wine".
- Organizer digest: "Anna no longer brings Dessert (now open), Wine on
  Fri 5 Feb" when a guest releases items ("Not me after all" or giving up
  the seat). Organizers' own changes are not reported back.

## Design
- After Sophie Taeuber-Arp: warm paper background, ink, red as main color,
  cobalt / ochre / sage as accents; flat shapes, small radius, offset
  ochre shadow on the chosen date; matching dark palette.
- Logo: grid of squares and circles (header, app icon, notifications).
- Every event gets its own shape composition, generated from its id:
  large on the sign-up page, as a slim strip on the guest page.

## +1 (linked companion)
- Two invitation links per event: normal, and "with +1". Guests joining
  via the +1 link may bring exactly one person (name at sign-up or later);
  organizers can allow a +1 or add one for any guest.
- The +1 is a guest of their own ("Dan, +1 of Cleo") and can get a
  personal link from Cleo (notifications, messages, bring list).
- Allocation treats the pair as one unit taking two seats; they move on to
  the next date together if two seats aren't free. "I'd also come alone"
  lets Cleo take a single last seat.
- Waitlist: offers only when two seats are free (one if alone is ok);
  Cleo answers for both; expired pair offers go back together.
- Cancelling: Cleo chooses "We both cancel" or "Only me – Dan still comes".
  Removing Cleo from the event removes Dan too.

## Further invitation links (e.g. only some dates)
- Besides the two standard links, any number of further links per event,
  each with a name (organizers only), "+1 allowed", and either all dates
  (also later ones) or only chosen dates.
- Guests remember the link they joined through; their +1 inherits it.
- A date-limited guest sees only the link's dates (plus any date where they
  have a seat, waitlist place or reservation) and only guests of those
  dates (plus their own +1/host); rankings and wishes of others are cut to
  that. Join page, guest page, preferences, booking and bring list are all
  filtered on the server; other guests still see everyone.
- Nobody can tell: guests never see link names, which link anyone used, or
  that dates are limited – same data shape for everyone, hidden dates
  answer like unknown ones, and "up to n dates" is capped at the dates a
  guest sees (for all guests alike). Only organizers see "via <link>".
- New dates are not added automatically: tick the links when adding a date.
- Unticking a date removes the link's guests' preferences for it (order and
  "only if needed" kept); seats and waitlist places stay.
- "Deactivate" stops new sign-ups (joined guests keep their dates); "New
  address" replaces the secret. Guest list shows "via <link name>".

## QR codes & printable invitation
- "QR code" button (shown only on tap) for both invitation links, a
  guest's own personal link, links for guests added by organizers, and the
  +1's personal link. Not for co-host links or the organizer area.
- Generated in the browser (qrcode-generator, served by the app): links
  and their secrets never go to an outside service. Logo in the middle,
  error correction H; verified by decoding screenshots.
- "Print" for invitation links: A5 page with the event's composition,
  title, dates and a large QR code.

## Party location (private until confirmed)
- Address and arrival notes per event in the settings.
- Only guests with a confirmed seat on a date that is still ahead get it
  from the server (published line-up or date fixed early); never on the
  join page, never for waitlisted guests or open offers.
- Shown as "📍 Where" under "Your date" with "Open in maps" (Apple Maps on
  Apple devices, Google Maps elsewhere; nothing sent until tapped), and as
  LOCATION (+ notes in DESCRIPTION) in the calendar file.
- Changing it notifies the guests who could see it ("the location has
  changed"), without the address in the notification.

## Organizer calendar feed
- iCal subscription for Google/Apple Calendar: every date of every event
  with its state – tentative ("? Fondue · 3 interested"), confirmed
  ("Fondue · 5/6", guests, offers, waitlist, bring list) or cancelled –
  plus the location and a link to the organizer page.
- Calendar apps can't log in via OAuth, so the feed has its own secret
  URL (/cal/<secret>.ics, public router); the app masks it in its log;
  "create new address" invalidates the old one. Language per URL.
- Refresh is up to the calendar app (Google: hours, up to a day).

## Nudging guests towards notifications
- Prompts at moments with a clear benefit: after picking a date ("know
  when your date is fixed"), on a waitlist ("don't miss a free seat"),
  with a confirmed seat ("reminder the day before").
- "Not now" hides a prompt for 7 days on that device; each moment has its
  own prompt, so a new moment (e.g. landing on the waitlist) asks again.
- iPhone: three-step guide with the Share symbol, in the welcome notice
  right after sign-up and in the prompts.
- Quiet 🔕 in the header while notifications are off; tap opens the switch.
- Organizers: "x of y guests have notifications on", 🔔 count per date in
  the line-ups, and a one-tap prepared reminder message to guests without
  notifications.

## Organizer line-up overview (all phases)
- Status on top: guests · placed/seated · waiting · dates stable/fixed, and
  a to-do list of what needs attention (ready to fix, not happening,
  blockers, guests without a date, offers for manual guests, free seats,
  open bring-list items) with direct buttons.
- Board: one column per date (seats, offers, free seats, waitlist,
  reasons, bring status) with fix / fix anyway / re-open / add / remove.
- Matrix guests × dates (rank and outcome) as a switch on wider screens.

## Languages
English, German (Swiss conventions), Swiss German (dialect), French, Italian.
Mobile first.

## Retention
All data deleted 90 days after the series' last session.

## Simple view for guests (default)
- Sign-up: name + "Which date suits you best?" in one step.
- Preference round: one tap on a date, saved immediately. "More options"
  opens the full editor (several dates, order, divider, comments, wishes);
  "Show all dates and who's coming" opens the overview.
- Booking: your date (calendar, cancel), or one tap to book a free date;
  waitlists and extra seats under "More options".
- Choice remembered per device; guests with choices beyond one date open
  in the full view automatically, so nothing is hidden or lost.

## Later
- **Simplified flow for organizers** (optional): e.g. first-come-first-served
  mode without a preference round, one-screen setup with defaults. Design
  now: all settings have defaults, series has a `mode` field, domain logic
  separate from UI. (Guests always start in the simple view; no per-series
  setting for that — decided.)
- Phase 2, further ideas: tasks (who sets up / cleans), costs.
- Line-up "tables" view: each date as a round table with seat dots around
  it (filled = confirmed, ring = offered, empty = free), color = state.

## Build order
1. Data model + allocation logic with tests  ✓
   (+ SQLite schema, series service, waitlist offers, outbox for notifications)
2. API (Fastify)  ✓
   `/api/admin/*` owner, `/api/cohost/*` co-host, `/api/join/*`, `/api/guest/*`
3. Owner / co-host / guest pages  ✓
   Preact + htm served from the app (no build step, no CDN), strict CSP,
   mobile first, tap-based ranking editor
4. i18n (en, de-CH, gsw, fr, it)  ✓  — built into the pages
5. Push + scheduler  ✓
   Web push (VAPID) per device and role, organizer updates bundled every
   30 min, background job every minute: deadline → line-up proposal,
   offer expiry, reminders (deadline −2 days, offer −2 h, session −1 day),
   finish + delete after 90 days. PWA manifest + service worker,
   .ics download for confirmed seats.
6. Docker Compose with Traefik labels + deploy guide  ✓
   Read-only, unprivileged container; daily SQLite backup (7 kept);
   routing and header protection verified against real Traefik v3.6.
