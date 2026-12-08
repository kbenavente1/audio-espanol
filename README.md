# Audio en Español — Nuvio catalog addon

Adds two rows to Nuvio:

- **Películas en Español para Padre**
- **Series en Español para Padre**

Only titles with a real Spanish **audio** track (Latino or Castellano) are listed.
Spanish subtitles never count. Each row has a Latino / Castellano filter. The
addon's description in Nuvio shows how many movies and series qualify and when the
list was last updated.

You install **one URL** in Nuvio. A free GitHub Action refreshes the list every day.

---

## One-time setup (about 10 minutes, all in the browser)

1. **Create a repo.** On github.com → New repository → name it
   `audio-espanol` → **Public** (free GitHub Pages needs a public repo; your
   keys stay private in step 3) → Create.
2. **Upload the files.** In the new repo click *uploading an existing file*,
   drag in everything inside this folder (including the `.github` folder), and
   commit.
3. **Add your secret(s).** Settings → Secrets and variables → Actions →
   *New repository secret*. Add at least one:
   - `PROVIDER_URL`: the manifest URL of the stream addon you already use in
     Nuvio (from that addon's configure page).
   - `SA_API_KEY`: a free key from https://developers.movieofthenight.com
4. **Turn on Pages.** Settings → Pages → Source: **GitHub Actions**.
5. **Run it once.** Actions tab → *Sync Spanish-audio catalogs* → *Run workflow*.
   Wait for the green check (a few minutes).

Your installation URL is now:

```
https://<your-github-username>.github.io/audio-espanol/manifest.json
```

## Install in Nuvio

Nuvio → **Addons** → install by URL → paste the URL above → Install.
The two rows appear on the Home screen (use *Reorder home catalogs* to move them).

---

## Daily updates

Nothing to do. The workflow runs every day at 09:17 UTC, refreshes the lists and
republishes them at the same URL; Nuvio picks up the new lists automatically.
Each run commits a small progress file, which also keeps GitHub from pausing the
schedule.

- **Refresh now:** Actions → *Sync Spanish-audio catalogs* → *Run workflow*.
- **Check status:** open `https://<user>.github.io/audio-espanol/` or
  `…/status.json` (counts, last update, source health).
- A yellow ⚠ on a run means a source had a problem; existing titles were kept.

## Reliability rules

- If the provider is down, times out, or returns empty results for most titles,
  **nothing is removed** that day.
- A title is removed only when the provider answers normally and none of its
  streams are labeled as Spanish audio.
- Titles not re-confirmed for 21 days expire, but only after runs where the
  source worked.
- Titles are keyed by IMDb id, so each appears once even if both sources find it.
- Movies and series are separate catalogs.

## Privacy

- `PROVIDER_URL` and `SA_API_KEY` live only in GitHub's encrypted secrets.
  GitHub masks them in logs, and the code logs only the provider's host name.
- The published site contains only titles, posters, descriptions, counts and
  timestamps. Tests check that the provider token never appears in output.
- The repo is public, so don't commit keys into files; use secrets.

## Updating the addon

- **New version of these files:** upload the changed files to the repo (same
  way as setup step 2). The next run uses them.
- **Change your provider or key:** Settings → Secrets → edit the secret, then
  *Run workflow*.
- **Rename the rows:** add Actions *variables* `MOVIES_CATALOG_NAME` /
  `SERIES_CATALOG_NAME` and run the workflow. If Nuvio still shows the old
  names, remove the addon and install the same URL again.

Optional variables: `PROVIDER_NAME` (label in descriptions), `MAX_PROBES`
(titles checked per day, default 150), `MIN_SPANISH_STREAMS` (default 1; 2 is
stricter), `COUNTRIES` (default `us,mx,es`).

## Uninstalling

1. **Nuvio:** open Addons, find *Audio en Español* and remove/uninstall it.
2. **Stop updates:** Actions → *Sync Spanish-audio catalogs* → ⋯ → *Disable
   workflow* (or delete the repo: Settings → Delete this repository).
3. **Revoke keys** (optional): delete the secrets, and regenerate your provider
   token on the provider's site if you want it fully retired.

---

## For tinkering

```
npm test                                              # simulated tests (no network)
PROVIDER_URL="…/manifest.json" npm run probe -- tt0110912 movie   # real provider check
npm run update && npm run serve                       # local preview on :7000
```

`npm run probe` shows how your provider's real stream labels are classified.
If it misses a format, add the label to `test/parser-test.js` and the word lists in
`src/stream-language.js`.

## Limitations

- Provider labels are free text, so expect occasional misses or mislabeled releases.
- Series are checked on S1E1; a dub only in later seasons can be missed.
- Only titles in Cinemeta's popular lists (plus anything the Streaming
  Availability API finds) are checked.
