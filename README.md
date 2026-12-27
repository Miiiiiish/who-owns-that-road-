# Who Owns That Road?

A free website for Victoria, Australia. Type an address or tap a road and it tells you
who manages the road (the state government or the local council) and who to contact
about problems like potholes.

Currently covers the councils listed in `docs/data/areas.json`: Melbourne's north, east and
west (see `COUNCILS` in `scripts/config.py`).


## Folder structure

```
who-owns-that-road-/
  docs/                  The website. GitHub Pages publishes this folder as-is.
    index.html           The page
    css/style.css        Look and layout
    js/app.js            Map, search and "who manages this road" logic
    vendor/leaflet/      Copy of the Leaflet map library (v1.9.4), so we don't rely on a CDN
    data/                Small, map-ready files the website loads
      roads_<council>.geojson     roads with name and manager
      boundary_<council>.geojson  council outline
      parks_<council>.geojson     park, reserve and state forest outlines in the council, with manager
      streets/<letter>.json       every named street and its suburb, for the search suggestions
      areas.json                  which councils are built, data dates and sources
      contacts.json               contact details (edited by hand, checked by a person)
  scripts/               Python that turns raw government data into the files in docs/data
    config.py            All settings in one place (layer names, field names, method dials)
    01_download.py       Downloads raw data into data/raw (roads, council, park and state forest boundaries, DTP roads)
    02_inspect.py        Prints the field names and values in the raw data
    03_build.py          Works out who manages each road, writes docs/data and data/review
    requirements.txt     Python packages needed
  data/
    raw/                 Downloads, exactly as received. Not committed (large, re-downloadable)
      councils/<council>/  roads, parks and state forests around one council
    interim/             Scratch working files. Not committed
    review/              Lists of roads a person should check. Committed
  DATA_SOURCES.md        What each dataset is, where it comes from, licence and what's verified
```

Why it's split this way: the website (`docs/`) only ever reads small finished files, so it
can be hosted for free with no server. All the heavy lifting happens beforehand in
`scripts/`, on your computer (or later in GitHub Actions). Raw data stays separate from
processed data so you can always rebuild from scratch and see exactly what came from where.

## Rebuilding the data

You need Python 3.10 or newer.

```
python -m venv .venv
.venv\Scripts\activate            (Windows)   or   source .venv/bin/activate   (Mac/Linux)
pip install -r scripts/requirements.txt

python scripts/01_download.py     downloads the councils listed in config.py
python scripts/02_inspect.py      optional: check field names after a data refresh
python scripts/03_build.py        builds the map files for the same councils
```

Then commit the changed files in `docs/data/` and `data/review/`.

Both scripts take the same options for which councils to work on:

```
--councils "WYNDHAM,MELTON"    just these (names as in Vicmap's lga_name)
--all                          every council in Victoria (79; alpine resorts are left out)
--list                         print the council names and stop
--refresh                      01_download.py only: download again even if already downloaded
```

Each council is downloaded into its own folder, and a council that's already there is
skipped, so if the government server goes down part way through, run the same command
again and it carries on. A build only rewrites the councils you name; the others keep
their existing map files.

Rough sizes: one metro council is 10 to 40 MB of raw data and 1 to 4 MB of map files;
a big rural council can be 100 MB raw and 5 MB of map files. **All of Victoria** is
roughly several GB raw and an estimated 250 MB of map files [CONFIRM by running it].
That's too much to commit to this repository on every refresh (see "Publishing all
of Victoria" below).

### Adding a council

1. Add its name (as spelt in Vicmap's `lga_name`, e.g. `BANYULE`) to `COUNCILS` in
   `scripts/config.py`, or name it with `--councils`. Run `01_download.py` then `03_build.py`.
2. Add its contact details to `docs/data/contacts.json`, checked against the council's own
   website. Until you do, the site says it doesn't have contact details for that council yet.
3. Read `data/review/review_<council>.csv` and the build output before publishing.

### Publishing all of Victoria

The scripts can build every council, but the map files shouldn't then be committed to git:
each monthly refresh would add hundreds of MB to the repository history, and GitHub
recommends keeping a repository under 1 GB. The better set-up is a GitHub Actions workflow
that downloads and builds the data on GitHub's machines and publishes the site straight to
GitHub Pages, without committing the map files. Not set up yet.

## How "who manages this road" is worked out

1. **State roads**: a Vicmap road segment is "state" when at least 70% of its length lies
   within 5 m of a line in the DTP Managed Roads dataset (proportional-length overlap).
2. **Council roads**: Vicmap's `responsible_auth_code` lists which council is responsible.
   In Nillumbik this is filled in for nearly every council road.
3. **Not council**: shown as "unknown" rather than assumed council when:
   - Vicmap names a non-council organisation (e.g. code 195, cemetery roads); or
   - the council's roads are well coded in Vicmap (Nillumbik) and the road has no code
     (mostly park and reservoir tracks, private roads, new estates); or
   - the council's roads aren't coded (all councils except Nillumbik) and Vicmap's road class
     says it's a track (class 7/9, or an unsealed class 6). Sealed, unnamed class 6 roads are
     mostly suburban laneways and are shown as "lane: probably council". Tested on Nillumbik: about 2% of council
     road length is wrongly caught by this rule, and some private roads are missed.
4. **Park roads**: a road that isn't a state road or a Vicmap-coded council road, and lies at
   least 50% inside a park or reserve (PARKRES) or a DEECA state forest (PLM25), is shown as a park
   road with the park or forest's name and manager (Parks Victoria, DEECA, Melbourne Water, etc.). Sealed, named streets caught this way are
   flagged "may be the council" and listed for review.
5. **Freeways and proposed roads**: Vicmap freeway segments (class 0) that aren't on DTP's list
   point people to DTP rather than the council. Proposed roads (road status "P", e.g. North East
   Link while under construction) are left off the map.
6. **Flags**: sections where the two sources disagree, near-intersection stubs, and boundary
   roads managed by a neighbouring council are flagged on the site and listed in
   `data/review/`.

## Changing the website code

After editing `docs/js/app.js` or `docs/css/style.css`, change the `?v=...` on their links in
`docs/index.html` (e.g. to today's date). Browsers keep files for up to 10 minutes, and without
this a phone can load the new page with the old code.

## Publishing on GitHub Pages

1. Merge this work into `main`.
2. On GitHub: **Settings > Pages**. Under "Build and deployment", Source: **Deploy from a branch**.
   Branch: **main**, folder: **/docs**. Save.
3. After a minute or two the site appears at `https://<your-github-username>.github.io/who-owns-that-road-/`.

To undo: Settings > Pages > set the branch to **None**. Nothing else changes.

## Licence and attribution

Data: © State of Victoria, CC BY 4.0. See `DATA_SOURCES.md`. Leaflet: BSD 2-Clause (see `docs/vendor/leaflet/LICENSE`).
