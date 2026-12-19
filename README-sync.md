# Behance → website sync

The website's projects come from Behance on their own. Post or edit on Behance and the site updates.

## How it works
- Every 6 hours, GitHub runs `scripts/sync-behance.mjs` (see `.github/workflows/sync-behance.yml`).
- It opens your Behance profile in a real browser and reads each project: title, cover, description, role, tools and every video.
- If anything changed, it updates `projects.js` and pushes it. Vercel then publishes the site within a minute.
- If Behance ever blocks the browser, it falls back to the Behance RSS feed (titles, covers, descriptions) and keeps the videos it already had. The site never loses data on a bad run.

## Update right now instead of waiting
GitHub → the `shady-portfolio` repo → **Actions** → **Sync from Behance** → **Run workflow**.

## Things you control (not on Behance)
Edit `project-overrides.json`, keyed by the Behance project number (the number in the project's link):
- `title` / `subtitle`: a shorter name for the site
- `category`: e.g. `AI Video`, `Commercial`
- `featured: true`: shows the project big in "Latest campaigns"

New projects get a title and category guessed from Behance until you add them here.

## Run it on your computer
```
npm install
npx playwright install chromium
npm run sync
```
