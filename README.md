# Who Owns That Road?

A free website for Victoria, Australia. Type an address or tap a road and it tells you
who manages the road (the state government or the local council) and who to contact
about problems like potholes.

The published site covers every council in Victoria once the "Build and publish" workflow has
run (see "Publishing" below). This repository also holds map files for 19 councils around
Melbourne (`COUNCILS` in `scripts/config.py`), for working on the site on your own computer.

## Folder structure

```
who-owns-that-road-/
  docs/                  The website. GitHub Pages publishes this folder as-is.
    index.html           The page
    report.html          "Report a mistake" page. Shows a Jotform form (its number is FORM_ID in the file)
    sitemap.xml          List of pages for search engines (rewritten when the site is published)
    robots.txt           Tells search engines they may read the site, and where the sitemap is
    css/style.css        Look and layout
    img/share-preview.png  Picture shown when a link is shared on Facebook, Messenger, etc.
    js/app.js            Map, search and "who manages this road" logic
    vendor/goatcounter/  Copy of the GoatCounter visitor counter script (count.js v5)
    vendor/leaflet/      Copy of the Leaflet map library (v1.9.4), so we don't rely on a CDN
    data/                Small, map-ready files the website loads
      roads_<council>.geojson     roads with name and manager
      boundary_<council>.geojson  council outline
      parks_<council>.geojson     park, reserve and state forest outlines in the council, with manager
      outlines.geojson            every council's outline, simplified, in one small file
      streets/<xx>.json           every named street and its suburb, for the search suggestions,
                                  split by the first two letters of the street name
      areas.json                  which councils are built, data dates and sources
      contacts.json               contact details (edited by hand)
  scripts/               Python that turns raw government data into the files in docs/data
    config.py            All settings in one place (layer names, field names, method dials)
    01_download.py       Downloads raw data into data/raw (roads, council, park and state forest boundaries, DTP roads)
    02_inspect.py        Prints the field names and values in the raw data
    03_build.py          Works out who manages each road, writes docs/data and data/review
    04_check.py          Checks the built files; stops a bad build being published
    05_council_pages.py  Makes a "Who manages roads in ...?" page for each council, and the sitemap
    requirements.txt     Python packages needed
  .github/workflows/
    publish.yml          Builds all of Victoria each month and publishes the site
  data/
    raw/                 Downloads, exactly as received. Not committed (large, re-downloadable)
      councils/<council>/  roads, parks and state forests around one council
    interim/             Scratch working files. Not committed
    review/              Lists of roads a person should check. Committed
  DATA_SOURCES.md        What each dataset is, where it comes from, licence and what's verified
```

Why it's split this way: the website (`docs/`) only ever reads small finished files, so it
can be hosted for free with no server. All the heavy lifting happens beforehand in
`scripts/`, on GitHub's computers or yours. Raw data stays separate from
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

You only need this to work on the scripts or preview the site. The published map data is built
by GitHub (see "Publishing"). Don't commit a statewide build: it's hundreds of MB.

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

Measured in December 2026, **all of Victoria** is about 5 GB of downloads and 290 MB of map files.
The download takes about 20 minutes when the server is healthy, and the build about ten
minutes on four processor cores. Visitors never load all of it: about 140 KB (compressed) to
open the page, then the councils they zoom in on. Most are well under 1 MB compressed; the biggest,
East Gippsland, is about 3 MB.

### Adding a council's contact details

Every council is on the map, but only those in `docs/data/contacts.json` have contact details.
For the rest, the site says it doesn't have them yet. Check details against the council's own
website, add them to that file and merge to `main`. The site updates in a couple of minutes.

Re-check the contacts every 6 months against Local Government Victoria's list and the council
websites, then change `collected` at the top of the file. That date is shown with every contact.

### Council pages

`python scripts/05_council_pages.py` makes a page for each council in `docs/councils/`, so people can find
the site through Google. The publish workflow runs it every time, using the latest map data and contacts.
The rules for which roads are listed are the dials at the top of the script. To turn the pages off,
remove the "Make the council pages and sitemap" step from `publish.yml`, the link to `councils/`
in `docs/index.html`, and run the workflow.

## How "who manages this road" is worked out

1. **State roads**: a Vicmap road segment is "state" when at least 70% of its length lies
   within 5 m of a line in the DTP Managed Roads dataset (proportional-length overlap).
2. **Council roads**: Vicmap's `responsible_auth_code` lists which council is responsible.
   In Nillumbik this is filled in for nearly every council road.
3. **Not council**: shown as "unknown" rather than assumed council when:
   - Vicmap names a non-council organisation (e.g. code 195, cemetery roads); or
   - the council's roads are well coded in Vicmap (Nillumbik) and the road has no code
     (mostly park and reservoir tracks, private roads, new estates); or
   - the council's roads aren't coded (most councils) and Vicmap's road class
     says it's a track (class 7/9, or an unsealed class 6). Sealed, unnamed class 6 roads are
     mostly suburban laneways and are shown as "lane: probably council". Tested on Nillumbik: about 2% of council
     road length is wrongly caught by this rule, and some private roads are missed.
   Named, unsealed class 6 roads ("Smith Road", but not "Smith Track", numbered roads like
   "Road 48", or anything in the Western Treatment Plant) are shown as "probably the
   council, check with them". They still count as "unknown" in the totals, with their length in
   `likely_council_km` in `areas.json`. In the three rural councils with enough codes to test, the
   council was recorded as manager for about 79% (Southern Grampians), 75% (Ararat) and 59% (East
   Gippsland) of their length, so expect some to be wrong. To turn the label off, set
   `LIKELY_MAX_AUTH_COVERAGE = 0` in `scripts/config.py` and rebuild. A road Vicmap codes to the
   council is always shown as the council's.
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

### Links to a road

Selecting a road puts its link in the address bar, e.g. `/#road=-37.721574,145.137036`. The numbers are
the middle of that section of road (latitude, longitude), so links keep working when the map data is
rebuilt, and don't reveal the address someone searched. Every link shows the same preview picture
on Facebook, because Facebook doesn't see the part after `#`.

## Publishing

The workflow in `.github/workflows/publish.yml` does it all:

- **Each month** (tries on the 2nd, 3rd and 4th, stops once one works): downloads all of Victoria,
  builds the map files, checks them and publishes.
- **When `docs/` changes on `main`**: publishes the new page or contacts with the map files from
  the last build.
- **By hand**: Actions tab > Build and publish > Run workflow.

The map files aren't committed. The last good build, and the one before it, are kept on the
`map-data` release. If a download or check fails, nothing is published and the site stays as it was.

**One-off set-up:** Settings > Pages > Build and deployment > Source: **GitHub Actions**.

**If a run fails**, open it on the Actions tab:

- *Download all councils* failed: the government server is probably down. Run the workflow again
  later. Councils already downloaded that month are kept.
- *Check before publishing* failed: the run's summary says which council changed and by how much.
  If the change is real, run it again with "Skip the comparison" ticked. The limits are at the top
  of `scripts/04_check.py`.

**To go back to the previous map data:** on the `map-data` release, download
`site-data-previous.tar.gz`, rename it `site-data.tar.gz`, upload it over the current one, then run
the workflow with "Download and build fresh map data" unticked.

**To stop using the workflow:** set the Pages source back to **Deploy from a branch**, `main`,
`/docs`. The site goes back to the 19 councils in the repository.

GitHub switches off scheduled workflows in a public repository after 60 days without a commit.
It emails you first, and the Actions tab has a button to switch it back on.

## Licence and attribution

Data: © State of Victoria, CC BY 4.0. See `DATA_SOURCES.md`. Leaflet: BSD 2-Clause (see `docs/vendor/leaflet/LICENSE`). GoatCounter count.js: ISC.
