"""
Settings shared by all the data scripts.

Layer and field names below were CHECKED against the live data on 2026-12-17
(run 02_inspect.py to re-check after a data refresh). If a name changes, the
scripts stop with a clear error rather than producing a wrong map.
"""
from pathlib import Path

# ---------------------------------------------------------------- folders
REPO_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = REPO_ROOT / "data" / "raw"            # untouched downloads (not committed)
INTERIM_DIR = REPO_ROOT / "data" / "interim"    # working files (not committed)
SITE_DATA_DIR = REPO_ROOT / "docs" / "data"     # small, map-ready files the website loads
REVIEW_DIR = REPO_ROOT / "data" / "review"      # lists for a person to check (committed)

# ---------------------------------------------------------------- area
# Councils built when no option is given. Names must match the council name in
# the LGA dataset (lga_name, e.g. "MOONEE VALLEY"). Run either script with
# --list to see every name, --councils "A,B" for a few, or --all for every
# council in Victoria.
COUNCILS = [
    # north and east (Dec 2026)
    "NILLUMBIK", "BANYULE", "MANNINGHAM", "WHITTLESEA", "DAREBIN", "BOROONDARA",
    "WHITEHORSE", "MAROONDAH", "YARRA", "YARRA RANGES", "MURRINDINDI",
    # west, plus Merri-bek and Hume, which fill the gap between west and north
    "BRIMBANK", "HOBSONS BAY", "MARIBYRNONG", "MELTON", "MOONEE VALLEY", "WYNDHAM",
    "MERRI-BEK", "HUME",
]

# Areas in the LGA dataset that aren't councils (alpine resorts and other
# unincorporated land, written "(UNINC)" in lga_name). --all leaves them out.
SKIP_NAME_PARTS = ["(UNINC)"]

# Each council's raw data is downloaded inside a box around its boundary,
# widened by this much (degrees, about 1 km) so boundary roads are complete.
BOX_MARGIN_DEG = 0.01

# ---------------------------------------------------------------- Vicmap (WFS)
# Victorian Government open data GeoServer, as listed on DataVic resource pages.
VICMAP_WFS_URL = "https://opendata.maps.vic.gov.au/geoserver/wfs"

# CHECKED: layer names. 01_download.py re-checks them against GetCapabilities
# every run and prints close matches if they change.
VICMAP_ROAD_LAYER = "open-data-platform:tr_road"
VICMAP_LGA_LAYER = "open-data-platform:lga_polygon"
# CHECKED: Parks and Conservation Reserves (PARKRES, published by DEECA).
# Fields used: name, manager (e.g. "Parks Victoria", "Melbourne Water Corporation").
VICMAP_PARK_LAYER = "open-data-platform:parkres"
# CHECKED: Public Land Management (PLM25, DEECA). PARKRES leaves out state
# forests, which cover much of Yarra Ranges and Murrindindi; PLM25 has them.
# Fields used: label (e.g. "Marysville State Forest"), mmtgen ("STATE FOREST"),
# mng_spec ("DEECA"). Only state forest polygons are used.
VICMAP_PLM_LAYER = "open-data-platform:plm25"
PLM_FOREST_FIELD = "mmtgen"
PLM_FOREST_VALUE = "STATE FOREST"
# Manager label given to state forest land (our own label, not a PLM25 value).
STATE_FOREST_MANAGER = "DEECA state forest"

# CHECKED: field holding the road name (e.g. "Main Hurstbridge Road").
# The first one that exists in the data is used.
ROAD_NAME_FIELDS = ["ezi_road_name_label"]

# CHECKED: the Vicmap road layer also holds walking trails and footbridges
# (feature_type_code). They are not roads, so leave them off the map.
EXCLUDE_FEATURE_TYPES = ["trail", "foot_bridge"]

# road_status values to leave off the map. "P" is almost certainly "proposed"
# (GUESS: not confirmed from the product description): 112 of the 117 North
# East Link segments, still under construction in Dec 2026, have it.
EXCLUDE_ROAD_STATUS = ["P"]

# CHECKED: responsible road authority code in Vicmap. Only filled in for some
# areas (mostly Nillumbik as at Dec 2026). Council codes match lga_code
# (356 = Nillumbik). What 195 etc. mean is NOT yet confirmed from an official
# code table. Used only as a cross-check, never as the answer on its own.
VICMAP_AUTH_FIELDS = ["responsible_auth_code"]

# CHECKED: council name field in the LGA layer (values like "NILLUMBIK").
LGA_NAME_FIELDS = ["lga_name"]

# ---------------------------------------------------------------- DTP Managed Roads
# Department of Transport and Planning open data portal (CKAN). We ask its API
# for the dataset record and pick the GeoJSON resource from it, rather than
# hard-coding a download link that may change.
DTP_CKAN_API = "https://opendata.transport.vic.gov.au/api/3/action/package_show"
DTP_DATASET_ID = "dtp-managed-roads"

# ---------------------------------------------------------------- method
# Projected coordinate system for measuring lengths in metres.
# EPSG:7899 = GDA2020 / Vicgrid: one system for the whole of Victoria.
# (Before Dec 2026 we used EPSG:7855, MGA zone 55, which only suits the east.)
METRIC_CRS = "EPSG:7899"

# A Vicmap road segment counts as state-managed when at least this share of
# its length lies within BUFFER_M metres of a DTP Managed Road line.
# Tested on Nillumbik (Dec 2026): 5 m / 0.7 removed most false "state" stubs at
# intersections; 2 m lost about 3 km of real state road where lines don't align.
BUFFER_M = 5
STATE_SHARE_THRESHOLD = 0.7

# Use Vicmap's authority code to mark "unknown" roads only when at least this
# share of a council's non-state segments have a code (Nillumbik: about 64%,
# and nearly all of the uncoded ones are unnamed unsealed tracks).
MIN_AUTH_COVERAGE = 0.5

# For councils whose roads aren't coded in Vicmap: road classes that are
# almost never council roads. class_code meanings are NOT confirmed from the
# Vicmap product description; this rule was tested on Nillumbik (Dec 2026),
# where the codes are known: it caught 529 km of non-council tracks and
# wrongly caught 13 km of council roads (about 2%).
TRACK_CLASS_CODES = ["7", "9"]   # always treated as tracks
MINOR_CLASS_CODES = ["6"]        # unsealed -> track; sealed and unnamed -> lane
                                 # (laneways in built-up councils like Darebin)

# Named, unsealed minor roads ("Smith Road", "Jones Lane") are often council roads,
# so they're labelled "probably the council" instead of "probably not". Tested
# Dec 2026 on the three rural councils with enough authority codes to check: the
# council was recorded as manager for about 79% of their length in Southern
# Grampians, 75% in Ararat and 59% in East Gippsland. Closer to towns it was lower:
# 56% in Wodonga and 4% in Nillumbik (only 9 km there). Roads named "... Track" were
# only about 20% overall, so names ending in these words don't count:
TRACK_NAME_TYPES = ["TRACK", "TRAIL", "FIRETRAIL", "FIREBREAK", "FIRELINE", "BREAK", "WALK",
                    "ACCESS"]    # ACCESS is a GUESS: too few coded examples to test
# Nor do numbered roads ("Road 48", "B2 Road"), or fire and private roads. Numbered
# names cluster in what look like plantations and works sites, and none of the
# council-coded roads we tested had one.
LIKELY_SKIP_NAMES = r"(?i)\d|\b(?:fire|private)\b"
# Whole localities to skip. Cocoroc is Melbourne Water's Western Treatment Plant.
LIKELY_SKIP_LOCALITIES = ["COCOROC"]
# Only guess "probably" where fewer than this share of non-state segments have a
# code. Above it, a blank code is itself a hint that the road isn't the council's.
# Set to 0 to turn the "probably the council" label off.
LIKELY_MAX_AUTH_COVERAGE = 0.1

# A road that isn't a state road or a coded council road counts as a park road
# when at least this share of its length lies inside a park or reserve.
# (Public road reserves are normally cut out of park boundaries, so roads
# through a park on a road reserve score low here and stay council/state.)
PARK_SHARE_THRESHOLD = 0.5
# Vicmap road classes never treated as park roads (major roads such as the
# North East Link corridor through Yarra Valley Parklands). Meanings of
# class_code are NOT confirmed from the product description; in our data
# classes 0-3 are freeways, highways and main roads.
MAJOR_CLASS_CODES = ["0", "1", "2", "3"]
# Freeways (GUESS: class 0 = freeway; every North East Link and freeway segment
# we looked at has it). Never shown as council roads.
FREEWAY_CLASS_CODES = ["0"]

# PARKRES "manager" values -> contact key in docs/data/contacts.json ("land_managers").
# Managers not listed here (e.g. "Committee of Management", "DEECA") are shown
# by name, with no contact details.
PARK_MANAGER_KEYS = {
    "Parks Victoria": "parks_victoria",
    "Parks Victoria as COM": "parks_victoria",
    "Parks Victoria MSA Schedule 4 Third Party Land": "parks_victoria",
    "Melbourne Water Corporation": "melbourne_water",
    "DEECA state forest": "deeca_forest",
}

# Map file size controls: simplify lines (metres) and round coordinates.
SIMPLIFY_M = 2
COORD_DECIMALS = 6   # about 0.1 m
# Council outlines in outlines.geojson, which every visitor downloads. Only drawn as
# thin lines on the zoomed-out map, so they can be rough. Raise to shrink the file.
OUTLINE_SIMPLIFY_M = 100

# Councils built at the same time. Lower this if the computer runs out of memory.
MAX_JOBS = 4

HTTP_HEADERS = {"User-Agent": "who-owns-that-road-data-script/0.1"}


# ---------------------------------------------------------------- helpers
def slug(council):
    """Council name -> file name part, e.g. "MOONEE VALLEY" -> "moonee_valley"."""
    return council.lower().replace(" ", "_").replace("-", "_")


def council_raw_dir(council):
    return RAW_DIR / "councils" / slug(council)


def council_args(description):
    """Command-line options shared by 01_download.py and 03_build.py."""
    import argparse
    p = argparse.ArgumentParser(description=description)
    g = p.add_mutually_exclusive_group()
    g.add_argument("--councils", help='comma-separated council names, e.g. "WYNDHAM,MELTON"')
    g.add_argument("--all", action="store_true", help="every council in Victoria")
    p.add_argument("--list", action="store_true", help="print the council names and stop")
    p.add_argument("--refresh", action="store_true",
                   help="download again even if already downloaded (01_download.py only)")
    return p


def pick_councils(args, known):
    """The councils to work on, checked against the names in the LGA data."""
    known = [k for k in known if not any(part in k for part in SKIP_NAME_PARTS)]
    if args.all:
        return known
    wanted = ([c.strip().upper() for c in args.councils.split(",") if c.strip()]
              if args.councils else COUNCILS)
    missing = [c for c in wanted if c not in known]
    if missing:
        import difflib
        hints = {m: difflib.get_close_matches(m, known, n=3) for m in missing}
        raise SystemExit(f"Not council names in the LGA data: {hints}. Run with --list to see them all.")
    return wanted


def lga_file_is_statewide(path):
    """Older downloads only held the councils near the download box."""
    import json
    names = {f["properties"]["lga_name"] for f in json.loads(path.read_text())["features"]}
    return len(names) > 70
