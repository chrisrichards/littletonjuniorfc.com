# Littleton Junior FC website

Migration of [littletonjuniorfc.com](https://littletonjuniorfc.com) from Joomla on AWS Lightsail to Astro on Cloudflare Workers. See [`migration-plan.md`](./migration-plan.md) for the full plan.

## Stack

- **Astro** (static + server endpoints via the Cloudflare adapter)
- **Cloudflare Workers** (static assets) — hosting, built by Workers Builds
- **Cloudflare D1** — pitch bookings database
- **Cloudflare Access** — email allowlist auth for booking managers
- **Pages CMS** — Git-based CMS for `people.json` and `teams.json`, configured in
  `.pages.yml` (hosted at pagescms.org; nothing to deploy, no dependency)

## Local development

```sh
npm install
npm run dev          # http://localhost:4321
npm run build        # build to ./dist
npm run preview      # preview the production build
```

## Project layout

```
public/              # static assets, _redirects, images, downloads
src/
  content/           # editable content (markdoc) — populated during migration
  components/        # Astro components
  layouts/           # page layouts
  pages/             # routes
  lib/               # D1 helpers, auth helpers
  styles/            # global CSS
wrangler.jsonc       # Cloudflare config (Worker + assets + D1 bindings)
astro.config.mjs     # Astro config
```

## Deployment

This is a **Worker with static assets**, not a Pages project — `wrangler.jsonc` has `main`
(the Worker entrypoint) plus `assets` (the prerendered site), which is what the Astro
Cloudflare adapter emits. Pages-specific commands (`wrangler pages …`) do not apply here.

| | |
| --- | --- |
| Worker name | `littletonjuniorfc` |
| Deployed URL | https://littletonjuniorfc.com (custom domain; `workers.dev` and preview URLs off) |
| Build | Workers Builds, connected to `github.com/chrisrichards/littletonjuniorfc.com` |
| Build command | `npm run build` |
| D1 | `ljfc-bookings`, bound as `DB` |

### Prerequisites

- Node `>=22.12.0` (see `engines` in `package.json`)
- Access to the Cloudflare account that owns the `littletonjuniorfc` project
- `npx wrangler login` (one-off, for manual deploys and D1 commands)

### Normal path — push to `main`

**Workers Builds** watches the repo and builds + deploys on every push to `main`. Nothing to
run locally. The build happens on Cloudflare's Linux builders, so its `sharp` differs from a
macOS one — the emitted AVIFs are a few hundred bytes off a local build's while being
visually identical. HTML and CSS come out byte-identical.

**A push to `main` is live** — `littletonjuniorfc.com` has served this Worker since the
cutover on 2026-12-18. There is no staging URL: the `workers.dev` and preview URLs are
switched off in `wrangler.jsonc`, so that nothing can reach the Worker around the zone's
rules (see [Cutover](#cutover-done-2026-12-18)). Check changes locally with
`npm run build && npm run preview` before pushing.

### Manual deploy

Only needed when bypassing Workers Builds (it is the normal path — prefer a push):

```sh
npm run build
npx wrangler deploy                # publish the existing build, live immediately
npx wrangler deploy --dry-run      # bundle only, publishes nothing
```

The adapter emits `dist/client` (static assets) and `dist/server` (the Worker entrypoint);
`wrangler.jsonc` wires both together, so `wrangler deploy` must run from the repo root
*after* a build — it does not build for you.

To stage a version **without** putting it live — useful for checking a build before it
serves traffic:

```sh
npx wrangler versions upload       # upload a version, receive no traffic
npx wrangler versions deploy       # promote a version to 100%
npx wrangler versions list         # version ids, timestamps, authors
npx wrangler deployments list      # what is actually serving
```

### Local development with bindings

`npm run dev` runs the site inside workerd via `@cloudflare/vite-plugin`, so D1 and vars are
available in dev — `import { env } from 'cloudflare:workers'` works there exactly as it does
in production. (`Astro.locals.runtime.env` was removed in Astro 6; the import replaces it.)

```sh
npm run dev         # workerd + local D1, http://localhost:4321
npm run build && npm run preview   # the built Worker, closest to production
```

Local vars live in `.dev.vars` (gitignored):

```
ACCESS_TEAM_DOMAIN=yellowfeather
ACCESS_AUD=<the Access application's AUD tag>
ADMIN_EMAILS=someone@example.com,another@example.com
```

On the Worker these are secrets, set with `npx wrangler secret put <NAME>`.
Secrets survive a deploy; dashboard-set plaintext variables can be wiped by one.

Because Access does not sit in front of a local dev server, `astro dev` fakes a sign-in.
Add `?as=` to any URL to become that person; the address is kept in a cookie from then on:

```
http://localhost:4321/schedule/book?as=mckeown.edward7@gmail.com   # a team manager
http://localhost:4321/schedule/book?as=chair@littletonjuniorfc.com # committee (admin)
http://localhost:4321/schedule/book?as=nobody@example.com          # not allowlisted
http://localhost:4321/schedule?as=                                 # sign out
```

An `x-dev-user:` header does the same for curl. Both paths live behind
`import.meta.env.DEV`, which is statically replaced at build time — neither string survives
into `dist/`, so they cannot be used against the deployed Worker.

### Bindings and secrets

D1 is declared in `wrangler.jsonc`, which Workers Builds reads from the repo — so a binding
added here reaches production on the next push, no dashboard step needed:

```jsonc
"d1_databases": [
  { "binding": "DB", "database_name": "ljfc-bookings", "database_id": "38d3059f-…" }
]
```

After changing bindings, regenerate the types:

```sh
npm run generate-types      # wrangler types → worker-configuration.d.ts (gitignored)
```

Local-only secrets go in `.dev.vars` (gitignored); deployed secrets go in
`npx wrangler secret put <NAME>`. Never commit either.

### D1

```sh
npx wrangler d1 execute ljfc-bookings --local  --file=./path/to/schema.sql   # local dev DB
npx wrangler d1 execute ljfc-bookings --remote --file=./path/to/schema.sql   # production
npx wrangler d1 execute ljfc-bookings --remote --command="SELECT * FROM bookings LIMIT 5"
```

The schema lives in `migrations/0001_bookings.sql` and is applied to both the local and
remote databases — see the next section for the commands.

### Pitch bookings (D1)

> **Booking sign-in is currently a shared coach login** (username and password in the
> `COACH_USERNAME` / `COACH_PASSWORD` Worker secrets and `.dev.vars`), kept at the club's request to match the old
> Joomla site. It is knowingly insecure: one password for everyone, no record of who booked,
> and the coach login can book, edit and delete for every team. See `src/lib/coach-login.ts`.
> The per-manager Cloudflare Access email sign-in described below is commented out in the
> booking pages (not deleted) and still protects the admin pages. `/schedule/book*` and
> `/api/bookings*` were removed from the Access application at cutover, which now covers
> `/admin*` only; switching the email sign-in back on means adding them again.

`/schedule` is public and server-rendered from D1; `/schedule/book` and `/api/bookings` need
the coach login (above). With the per-manager email sign-in, they sit behind Cloudflare
Access instead, and managers can create, edit and delete bookings for their own squads;
committee members for any. Delete is a soft cancel — the row stays with `cancelled_at` set,
so the slot frees up but the record of who booked what is kept. Schema lives in `migrations/`:

```sh
npx wrangler d1 execute ljfc-bookings --local  --file=./migrations/0001_bookings.sql
npx wrangler d1 execute ljfc-bookings --local  --file=./scripts/seed-bookings.sql   # dev rows
npx wrangler d1 execute ljfc-bookings --remote --file=./migrations/0001_bookings.sql
```

Importing the old Joomla bookings — reads the dump, writes SQL, touches no database:

```sh
node scripts/migrate-bookings.mjs                      # cutoff 2026-09-01, ../current/ljfc-db.sql
node scripts/migrate-bookings.mjs --dump ~/fresh-dump.sql
node scripts/migrate-bookings.mjs --cutoff 2026-10-01   # override if the cutover slips
npx wrangler d1 execute ljfc-bookings --local --file=./scripts/out/bookings-import.sql
```

It reports what it kept, what it rejected, what it imported with a caveat
(`scripts/out/bookings-unmapped.csv`), and every pair of bookings that overlap on the same
pitch (`scripts/out/bookings-conflicts.csv`). Club policy is one team per pitch at a time, but
the old system never enforced it and this import writes SQL directly — so read the conflicts
file and resolve those rows before applying to `--remote`.

Who may book is derived from content, not a separate list: managers come from the 45 squads
in `teams.json`, admins from three places, in order of privacy:

1. the committee group in `people.json` — already published on the club website
2. `adminEmails` in `settings/bookings.json` — addresses you don't mind committing
3. the `ADMIN_EMAILS` secret on the Worker — comma-separated, for addresses that must not
   appear in this **public** repo

`allowlist()` in `src/lib/squads.ts` returns every address the Access policy should admit,
including those from the secret. Note that being on the Access policy is not enough on its
own: Access proves who you are, and this list decides what you may do.

#### Where the Access allowlist actually lives

The addresses are **not** inline in the Access policy. They are held in a Cloudflare list
named **`LJFC Emails`**, in the dashboard under:

> **Zero Trust → Reusable components → Lists**

The Access application (`/admin*`; it also covered `/schedule/book*` and `/api/bookings*`
before the coach login) references that list, so
adding or removing someone is done there, in one place, rather than by editing the policy.

**These are two separate gates, and they drift.** The list decides who may *reach* the
Worker; `roleFor()` in `src/lib/squads.ts` decides what they may *do* once they arrive, and
it reads `teams.json`, `people.json`, `settings/bookings.json` and the `ADMIN_EMAILS` secret.
Adding someone to `LJFC Emails` alone gets them past Access and then straight into
*"<email> is not on the list of team managers."* Changing a manager in `teams.json` and
redeploying does not touch the list. Whenever you change one, check the other:

```sh
node scripts/print-allowlist.mjs        # 49 addresses, one per line
```

That reimplements `allowlist()` against the JSON directly — `squads.ts` itself imports
`cloudflare:workers` and cannot run outside a Worker. It therefore prints everything except
addresses held only in the `ADMIN_EMAILS` secret, which by design are not in this repo.

#### Adding and removing people (do this every season)

**Every change is two places.** The Cloudflare list decides who gets *in*; the repo decides
what they may *do*. Doing only one is the most likely mistake, and each half fails
differently:

| Did only… | Symptom |
|---|---|
| the `LJFC Emails` list | They sign in fine, then see *"… is not on the list of team managers."* |
| the repo | Access refuses them at the login page; they never reach the site |

**A squad changes manager** (the common case):

1. Edit that squad's `managerEmail` and `managerName` — on the [admin Teams page](#admin-pages)
   (`/admin/teams`), in Pages CMS, or in `src/content/teams.json` directly and push. Workers Builds deploys it. This also updates the Teams page, which reads
   the same file. It does **not** touch Contact Us — that page is built from `people.json`
   (committee + age-group coordinators), a separate list. A coordinator is not a squad
   manager and gets no booking rights from being on it.
2. If you used the admin pages, **`LJFC Emails`** has already been updated. Otherwise (Pages
   CMS, a direct push), save either admin page once with no changes to rebuild it, or add the
   new address to the list in the dashboard and remove the old one — unless the old one still
   appears elsewhere in `node scripts/print-allowlist.mjs` (someone may manage two squads, or
   also sit on the committee).

**Someone joins or leaves the committee** (admins can book for any squad):

- If their address is already published on the club website, add them to the committee group
  in `src/content/people.json`.
- If not, but you don't mind it being in this **public** repo, use `adminEmails` in
  `src/content/settings/bookings.json`.
- If it must not be public, use the Worker secret:

  ```sh
  npx wrangler secret put ADMIN_EMAILS      # comma-separated
  ```

  **This replaces the whole value — it does not append.** You cannot read the current value
  back, so paste the full list including the existing addresses. Keep a record somewhere
  outside the repo.

Then rebuild `LJFC Emails` as above (a no-change save on an admin page picks up the new
secret too).

**Removing someone in a hurry:** take them out of `LJFC Emails` first. That is the gate that
stops them reaching the Worker at all, and it takes effect without a deploy. Tidy up the repo
side afterwards. Note that removal from the list does not tear down a session they already
hold — revoke it under the user in Zero Trust if that matters.

##### One thing that catches people out

A booking stores the squad's manager email *as it was when the booking was written*
(`manager_email`, from `teams.json` — see `api/bookings.ts`), not the address of whoever was
signed in. So after a manager handover, that squad's **existing** bookings still carry the
old manager's address and the new manager cannot edit them — `canManage()` refuses. A
committee admin can edit anything, and doing so rewrites `manager_email` to the current
manager. So after a handover, have an admin open and re-save any of that squad's future
bookings, or leave them for the admin to manage.

### Admin pages

`/admin/teams` and `/admin/people` let committee admins (`roleFor()` → `admin`) edit
`teams.json` and `people.json` from the browser, signed in through Cloudflare Access like the
booking pages — no GitHub account needed. Pages CMS keeps working alongside them.

They don't write anything at runtime. A save commits the file to `main` through the GitHub
API, exactly as a Pages CMS save does, and the push triggers the normal Workers Builds deploy,
so every public page stays static and the change shows up in 1–2 minutes. In more detail:

- **Loaded from GitHub, not the build.** The form shows the file as it is on `main` now, so it
  includes Pages CMS edits that haven't deployed yet.
- **No silent overwrites.** Each save carries the version it started from; if the file changed
  in between (another admin, a Pages CMS save) the save is refused and the edits stay on screen.
- **Checked before committing** with the same schema the build uses (`src/lib/content-schemas.ts`),
  plus: valid emails, unique squad names per age group, only `<br>` allowed in fields rendered
  as HTML, and the four people Official Info shows (`officialInfoPeople`) can't be removed.
- **Bookings.** A squad's id comes from its age group and name (`u13` + Broncos → `u13-broncos`),
  so renaming, moving or removing a squad detaches its bookings. The Teams page lists squads with
  upcoming bookings and asks for confirmation first.
- **Booking access.** Every save — including one with no changes — rebuilds **`LJFC Emails`**
  through the Cloudflare API to exactly: squad managers, admins from the JSON, and the
  `ADMIN_EMAILS` secret. Anything else on the list is removed, and the page shows what was added
  and removed. If the API call fails (or `CF_API_TOKEN` isn't set) the page falls back to listing
  what to change in the dashboard by hand.
- **Commits** read `Update src/content/… (via admin pages)` and name the editor only if their
  address is already published on the site — admins kept in the `ADMIN_EMAILS` secret stay out
  of this public repo.
- Age groups (U6–U18) are fixed; only their year labels and squads are editable. Admins can
  reach the pages from a link on `/schedule/book`.

#### Setting up (once)

1. **Protect the pages.** In Zero Trust → Access → Applications, add the path `/admin*` to the
   application that already covers `/schedule/book*` and `/api/bookings*`. It must be the same
   application: the Worker verifies the token against that application's AUD (`ACCESS_AUD`).
   Until this is done the pages show *"Not signed in"* and change nothing.
2. **Create a GitHub token.** GitHub → Settings → Developer settings → Fine-grained tokens:
   repository access **only** `chrisrichards/littletonjuniorfc.com`, permission
   **Contents: Read and write**, nothing else. Pick an expiry and note it — saves fail with a
   GitHub 401 once it lapses.
3. **Give it to the Worker:**

   ```sh
   npx wrangler secret put GITHUB_TOKEN
   ```

4. **Create a Cloudflare API token** for the list. Dashboard → My Profile → API Tokens →
   Create Custom Token: permission **Account → Zero Trust → Edit**, account resources limited
   to this account. Then:

   ```sh
   npx wrangler secret put CF_API_TOKEN
   ```

   Save either admin page once with no changes to rebuild the list straight away.

`GITHUB_REPO`, `GITHUB_BRANCH` and `CF_ACCOUNT_ID` are plain vars in `wrangler.jsonc`. Without
`GITHUB_TOKEN` the pages say saving isn't set up; without `CF_API_TOKEN` they save but leave
the list to be edited by hand.

Locally, `astro dev` with `?as=chair@littletonjuniorfc.com` signs you in as an admin. Saving
needs `GITHUB_TOKEN` in `.dev.vars`; set `GITHUB_BRANCH` there to a scratch branch so local
tests don't commit to `main` and deploy.

### Cutover (done 2026-12-18)

`littletonjuniorfc.com` now serves this Worker. What was done, and where it lives:

- **DNS moved from GoDaddy to Cloudflare** (nameservers `christina` / `luke.ns.cloudflare.com`).
  Club email is Fastmail and was carried across: the two MX records, the SPF TXT, and the
  `fm1`–`fm3._domainkey` DKIM CNAMEs. **The DKIM CNAMEs must stay DNS only (grey cloud)** —
  the import proxied them, which silently broke DKIM signing.
- **The Worker is a custom domain on the apex.** `www` is a proxied CNAME to the apex, and a
  Redirect Rule (Rules → Redirect Rules, `www to apex`) sends it to
  `https://littletonjuniorfc.com${path}` with a 301, keeping the query string.
- **Always Use HTTPS** is on (SSL/TLS → Edge Certificates); without it the apex served plain
  HTTP and `http://www` returned 522.
- **Access** now covers `/admin*` only, on `littletonjuniorfc.com` (same application, so
  `ACCESS_AUD` is unchanged). Booking uses the shared coach login.
- **Bookings** — 192 imported from the 2026-12-18 Joomla dump (from 2026-09-01), with the
  club's fixes to five rows applied in `scripts/migrate-bookings.mjs` (`CORRECTIONS`). The
  pre-import D1 state is in `scripts/out/d1-before-final.sql` (not committed); D1 Time
  Travel covers the rest.
- **`workers_dev` and `preview_urls` are off** in `wrangler.jsonc`.
- **Rate limit on `/api/coach-login`** (zone → Security → Security rules, `coach-login brute
  force`): 5 requests per 10 s per IP, then blocked for 10 s — the most the Free plan allows,
  so a long random `COACH_PASSWORD` is still the real protection. Tested: the 6th quick bad
  login gets a 429. The rule is why the `workers.dev` URL must stay off.
- **Joomla's `coach` user is blocked**, so visitors whose DNS still points at Lightsail can't
  book there. The last Joomla booking was created 2026-12-11 and is in D1.

Still to do:

- **Decommission Lightsail** after ~2 weeks of clean running (from about 2027-01-01): take
  one last dump and check `josbg_jux_timetable_events` is unchanged (re-import if not), then
  a final backup, stop the instance, cancel the subscription.
- **Booking review leftovers** (`scripts/out/bookings-review.txt`): four pitch clashes
  imported as-is (only 21 Feb 2027, Eagles U15 / Legends U18 on Bottom, is still ahead) and
  two 3 Oct rows with no pitch, not imported.
- **The CMS has not been used by an editor yet.** `.pages.yml` (branch `spike/pages-cms`)
  covers `people.json` and `teams.json`, but nobody has opened it in the Pages CMS UI.
- **Legacy Joomla URLs** (`index.php?option=com_*`, `/component/*`) deliberately 404. The
  one exception is the PDFs, which moved from `/images/downloads/` to `/downloads/` and
  carry a 301 in `public/_redirects`.
