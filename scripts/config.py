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
# Councils to build. Name must match the council name in the LGA dataset
# (case-insensitive). Add more councils here later.
COUNCILS = ["NILLUMBIK", "BANYULE", "MANNINGHAM",
            "WHITTLESEA", "DAREBIN", "BOROONDARA", "WHITEHORSE", "MAROONDAH", "YARRA",
            "YARRA RANGES", "MURRINDINDI"]

# Rough boxes (lon/lat) used only to keep downloads small. Together they cover
# the councils above with a margin. Add a box when adding councils further out.
# Features in more than one box are downloaded once.
DOWNLOAD_BBOXES = [
    (144.90, -37.92, 145.55, -37.36),   # inner and outer northeast Melbourne
    (145.10, -38.00, 146.25, -36.90),   # Yarra Ranges and Murrindindi
]  # each is: min lon, min lat, max lon, max lat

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
# EPSG:7855 = GDA2020 / MGA zone 55 (covers Melbourne).
METRIC_CRS = "EPSG:7855"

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

HTTP_HEADERS = {"User-Agent": "who-owns-that-road-data-script/0.1"}
