"""
Step 3: work out who manages each road and write small map-ready files.

    python scripts/03_build.py                       councils listed in config.py
    python scripts/03_build.py --councils "WYNDHAM,MELTON"
    python scripts/03_build.py --all                 every council downloaded

Councils not in this run keep their existing map files; areas.json and the
street search lists cover every council that has map files.

Method (proportional-length overlap):
  1. Take every Vicmap road segment inside the council boundary.
  2. Draw a corridor BUFFER_M metres either side of every DTP Managed Road.
  3. Measure what share of each Vicmap segment's length falls in that corridor.
  4. Share >= STATE_SHARE_THRESHOLD  -> "state", otherwise -> "council".
  5. Cross-check against Vicmap's own responsible authority code (where filled
     in): flag disagreements, spot neighbouring-council boundary roads, and
     mark roads on no public list as "unknown" instead of guessing "council".
     Where a council's roads aren't coded, tracks and unsealed/unnamed minor
     roads are marked "unknown" using Vicmap's road class. Named, unsealed minor
     roads are "unknown" too, but labelled "probably the council" (why = likely).
  6. Roads mostly inside a park or reserve (PARKRES) or a state forest (PLM25)
     that aren't state or Vicmap-coded council roads -> "park", with the park
     or forest and its land manager.

Outputs (in docs/data/, loaded by the website):
  roads_<council>.geojson     road lines with name + manager
  boundary_<council>.geojson  council outline
  parks_<council>.geojson     park, reserve and state forest outlines in the council (with manager)
  outlines.geojson            every council's outline, simplified, in one small file
                              (loaded on every visit; the detailed boundary_ file
                              loads with a council's roads)
  areas.json                  list of councils built, and data dates
  streets/<xx>.json           street names + suburbs for the search suggestions, split
                              by the first two letters so the site loads only one part
And in data/review/: review_<council>.csv, roads where the sources disagree.
"""
import contextlib
import io
import json
import os
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import date

import geopandas as gpd
import pandas as pd
import shapely

import config as C


def first_present(gdf, candidates, what):
    for c in candidates:
        if c in gdf.columns:
            return c
    return None


def only_lines(geom):
    """Clipping can leave stray points or mixed collections where a road just
    touches the boundary. Keep only the line parts (or None if there are none)."""
    if geom is None or geom.is_empty:
        return None
    if geom.geom_type in ("LineString", "MultiLineString"):
        return geom
    parts = [p for p in shapely.get_parts(geom)
             if p.geom_type in ("LineString", "MultiLineString")]
    if not parts:
        return None
    return shapely.line_merge(shapely.multilinestrings(
        [l for p in parts for l in shapely.get_parts(p)]))


def council_polygon(lga, council):
    """Return the council's boundary as one polygon (metric CRS)."""
    field = first_present(lga, C.LGA_NAME_FIELDS, "LGA name")
    if field:
        hit = lga[lga[field].astype(str).str.upper().str.strip() == council]
    else:
        hit = lga.iloc[0:0]
    if hit.empty:
        # Fall back: look for the name in any text column.
        text_cols = [c for c in lga.columns if lga[c].dtype == object]
        mask = pd.Series(False, index=lga.index)
        for c in text_cols:
            mask |= lga[c].astype(str).str.upper().str.strip() == council
        hit = lga[mask]
        if hit.empty:
            sys.exit(f"Couldn't find council '{council}' in the LGA data. "
                     "Run 02_inspect.py to see the names used.")
        print(f"  NOTE: found {council} by searching all columns. "
              f"Add the right field to LGA_NAME_FIELDS in config.py.")
    return shapely.union_all(hit.to_crs(C.METRIC_CRS).geometry.values)


def build_council(council, lga, lga_codes, roads, dtp, parks):
    print(f"\n=== {council}")
    boundary = council_polygon(lga, council)

    # 1. Vicmap roads inside the council, clipped to the boundary.
    r = roads[roads.intersects(boundary)].copy()
    if "feature_type_code" in r.columns:
        r = r[~r["feature_type_code"].isin(C.EXCLUDE_FEATURE_TYPES)]
    if "road_status" in r.columns:
        r = r[~r["road_status"].astype(str).isin(C.EXCLUDE_ROAD_STATUS)]
    r["geometry"] = [only_lines(g) for g in r.intersection(boundary)]
    r = r[r.geometry.notna()].copy()
    r = r[r.length > 0.5].copy()
    print(f"  Vicmap road segments in area: {len(r)}")

    # 2. Corridor around DTP Managed Roads near this council.
    near = dtp[dtp.intersects(boundary.buffer(1000))]
    print(f"  DTP Managed Road features nearby: {len(near)}")
    corridor = shapely.union_all(near.buffer(C.BUFFER_M).values) if len(near) else None

    # 3. Share of each segment's length inside the corridor.
    if corridor is None:
        r["state_share"] = 0.0
    else:
        shapely.prepare(corridor)
        inside = shapely.intersection(r.geometry.values, corridor)
        r["state_share"] = shapely.length(inside) / r.length.values

    # 4. Classify.
    r["manager"] = (r["state_share"] >= C.STATE_SHARE_THRESHOLD).map(
        {True: "state", False: "council"})

    # 5. Work out which non-state roads are NOT council roads ("unknown"), and
    #    flag anything a person should double-check. In order:
    #    (a) Vicmap names another organisation (a code that isn't a council code,
    #        e.g. 195, which covers cemetery roads) -> unknown, why = other_org
    #    (b) Vicmap names a NEIGHBOURING council -> boundary road (other_council)
    #    (c) If this council's roads are well coded in Vicmap (Nillumbik):
    #        non-state roads with no code -> unknown, why = no_code
    #        Otherwise (Banyule, Manningham as at Dec 2026): use the road class:
    #        tracks and unsealed/unnamed minor roads -> unknown, why = track
    #        named, unsealed minor roads             -> unknown, why = likely
    #        A road coded to this council is always the council's.
    share = r["state_share"]
    r["check"] = ""
    r.loc[(share > 0.2) & (share < 0.8), "check"] = "borderline"
    r["other_council"] = ""
    r["why"] = ""
    not_state = r["manager"] == "council"
    auth = first_present(r, C.VICMAP_AUTH_FIELDS, "authority")
    code = (r[auth].astype("string").str.replace(r"\.0$", "", regex=True) if auth
            else pd.Series(pd.NA, index=r.index, dtype="string"))
    own = next((k for k, v in lga_codes.items() if v == council), None)

    other_org = not_state & code.notna() & ~code.isin(list(lga_codes))
    r.loc[other_org, ["manager", "why"]] = ["unknown", "other_org"]

    r.loc[(code == own) & (r["manager"] == "state"), "check"] = "disagree"
    neighbour = code.isin([k for k in lga_codes if k != own]) & (r["manager"] == "council")
    r.loc[neighbour, "other_council"] = code[neighbour].map(lga_codes).map(C.slug)

    coverage = code[not_state].notna().mean() if not_state.any() else 0
    print(f"  Vicmap authority code filled in for {coverage:.0%} of non-state segments")
    if coverage >= C.MIN_AUTH_COVERAGE:
        rule = not_state & code.isna()
        r.loc[rule, ["manager", "why"]] = ["unknown", "no_code"]
        print("  -> using it: non-state segments with no code marked 'unknown'")
    else:
        cls = r["class_code"].astype(str).str.replace(r"\.0$", "", regex=True)
        sealed = r["road_seal"].astype(str).str.replace(r"\.0$", "", regex=True) == "1"
        unnamed = r[first_present(r, C.ROAD_NAME_FIELDS, "")].fillna("Unnamed").isin(["", "Unnamed"])
        track = cls.isin(C.TRACK_CLASS_CODES) | (cls.isin(C.MINOR_CLASS_CODES) & ~sealed)
        # Sealed, unnamed minor roads are mostly suburban laneways: often the
        # council's, sometimes private rights of way. Labelled separately.
        lane = cls.isin(C.MINOR_CLASS_CODES) & sealed & unnamed
        # Named, unsealed minor roads: often the council's (see config.py). Where a fair
        # few roads are coded but this one isn't, we can't say either way.
        likely = (cls.isin(C.MINOR_CLASS_CODES) & ~sealed & ~unnamed &
                  ~r["road_type"].fillna("").str.upper().isin(C.TRACK_NAME_TYPES) &
                  ~r[first_present(r, C.ROAD_NAME_FIELDS, "")].fillna("").str.contains(C.LIKELY_SKIP_NAMES) &
                  ~r["left_locality"].fillna("").str.upper().isin(C.LIKELY_SKIP_LOCALITIES))
        likely_why = "likely" if coverage < C.LIKELY_MAX_AUTH_COVERAGE else "no_code"
        free = ((r["manager"] == "council") & (r["other_council"] == "") &
                ~(code == own).fillna(False).astype(bool))
        r.loc[free & track, ["manager", "why"]] = ["unknown", "track"]
        r.loc[free & likely, "why"] = likely_why
        r.loc[free & lane & ~track, ["manager", "why"]] = ["unknown", "lane"]
        print(f"  -> too sparse: used road class instead; {(free & track & ~likely).sum()} track, "
              f"{(free & likely).sum()} named unsealed ('{likely_why}') and "
              f"{(free & lane & ~track).sum()} lane segments marked 'unknown'")
    # (d) Freeways (Vicmap class 0) are never council roads. One that isn't on
    #     DTP's list is a new section or a toll road: label it, send people to DTP.
    cls0 = r["class_code"].astype(str).str.replace(r"\.0$", "", regex=True).isin(C.FREEWAY_CLASS_CODES)
    fw = cls0 & (r["manager"] != "state")
    r.loc[fw, ["manager", "why", "other_council"]] = ["unknown", "freeway", ""]
    if fw.any():
        print(f"  Freeway segments not on DTP's list: {fw.sum()} (labelled 'freeway')")
    if auth:
        print(f"  Cross-check: overlap result vs Vicmap '{auth}' (segment counts)")
        print(pd.crosstab(code.fillna("(blank)"), r["manager"]).to_string())
    print(f"  Flags: {r['check'].value_counts().to_dict()}  "
          f"neighbouring-council segments: {(r['other_council'] != '').sum()}")

    # 6. Park roads: not a state road or a coded council road, and mostly inside
    #    a park or reserve (PARKRES) -> manager "park", with the park's name and
    #    land manager. Vicmap-coded council roads are left alone: Vicmap's own
    #    code beats our inference.
    r["park"] = ""
    r["park_mgr"] = ""
    r["park_key"] = ""
    near_parks = parks[parks.intersects(boundary)]
    if len(near_parks):
        park_union = shapely.union_all(near_parks.geometry.values)
        shapely.prepare(park_union)
        in_share = shapely.length(shapely.intersection(r.geometry.values, park_union)) / r.length.values
        coded_council = code.isin(list(lga_codes))
        cls = r["class_code"].astype(str).str.replace(r"\.0$", "", regex=True)
        major = cls.isin(C.MAJOR_CLASS_CODES)   # freeways, highways, arterials: never park roads
        candidate = ((r["manager"] != "state") & ~coded_council & ~major &
                     (in_share >= C.PARK_SHARE_THRESHOLD))
        # Which park: the one containing the middle of the road segment.
        mids = gpd.GeoDataFrame(geometry=r.loc[candidate].geometry.interpolate(0.5, normalized=True),
                                crs=C.METRIC_CRS)
        hit = gpd.sjoin(mids, near_parks[["name", "manager", "geometry"]], predicate="within", how="left")
        hit = hit[~hit.index.duplicated()]
        found = hit["name"].notna()
        idx = hit.index[found]
        r.loc[idx, "manager"] = "park"
        r.loc[idx, "why"] = ""
        r.loc[idx, "park"] = hit.loc[idx, "name"].astype(str)
        r.loc[idx, "park_mgr"] = hit.loc[idx, "manager"].astype(str)
        r.loc[idx, "park_key"] = hit.loc[idx, "manager"].map(C.PARK_MANAGER_KEYS).fillna("")
        # Sealed, named ordinary streets inside a park might be the park's or the
        # council's (e.g. a street ending at a park): flag for a person to check.
        sealed = r["road_seal"].astype(str).str.replace(r"\.0$", "", regex=True) == "1"
        named = ~r[first_present(r, C.ROAD_NAME_FIELDS, "")].fillna("Unnamed").isin(["", "Unnamed"])
        street = r.index.isin(idx) & cls.isin(["4", "5"]) & sealed & named
        r.loc[street, "check"] = "park_street"
        print(f"  Park roads: {len(idx)} segments, "
              f"{r.loc[idx].length.sum()/1000:.1f} km, in {r.loc[idx, 'park'].nunique()} parks")
        print("    by manager (km):",
              (r.loc[idx].length.groupby(r.loc[idx, "park_mgr"]).sum() / 1000).round(1).to_dict())

    # Tidy for the web.
    name_field = first_present(r, C.ROAD_NAME_FIELDS, "road name")
    if not name_field:
        sys.exit(f"No road name field found. Tried {C.ROAD_NAME_FIELDS}. "
                 "Run 02_inspect.py and update ROAD_NAME_FIELDS in config.py.")
    r["name"] = (r[name_field].fillna("").astype(str).str.strip()
                 .replace({"": "Unnamed road", "Unnamed": "Unnamed road"}))
    # Suburb, for the prefilled report. Vicmap stores the locality on each side
    # of the road (CHECKED: left_locality / right_locality); use the left, else the right.
    suburb = pd.Series("", index=r.index)
    for col in ("right_locality", "left_locality"):
        if col in r.columns:
            v = r[col].fillna("").astype(str).str.strip()
            suburb = v.where(v != "", suburb)
    out = gpd.GeoDataFrame({
        "name": r["name"],
        "suburb": suburb.str.title(),
        "manager": r["manager"],
        "check": r["check"],
        "other_council": r["other_council"],
        "why": r["why"],
        "park": r["park"],
        "park_mgr": r["park_mgr"],
        "park_key": r["park_key"],
    }, geometry=r.geometry.simplify(C.SIMPLIFY_M), crs=C.METRIC_CRS).to_crs("EPSG:4326")

    # Review list for a person: one row per road name, worst first.
    flagged = r[r["check"].isin(["disagree", "park_street"]) | (r["other_council"] != "") |
                ((r["manager"] == "unknown") & (r["name"] != "Unnamed road"))]
    review = (flagged.assign(metres=flagged.length)
              .groupby(["name", "manager", "check", "other_council"], as_index=False)
              .agg(segments=("metres", "size"), metres=("metres", "sum"),
                   mean_share=("state_share", "mean"), vicmap_ufi=("ufi", lambda s: " ".join(map(str, s))))
              .sort_values("metres", ascending=False).round({"metres": 0, "mean_share": 2}))
    slug = C.slug(council)
    write_geojson(out, C.SITE_DATA_DIR / f"roads_{slug}.geojson")
    # Park outlines for the map, cut to the council so neighbours don't draw them twice.
    shown = near_parks[["name", "manager", "geometry"]].copy()
    shown["geometry"] = shown.geometry.intersection(boundary)
    shown = shown[~shown.geometry.is_empty]
    if len(shown):
        shown = shown.dissolve(by=["name", "manager"], as_index=False)
        shown["geometry"] = shown.geometry.simplify(10)
        shown = shown[shown.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
    write_geojson(gpd.GeoDataFrame(shown, geometry="geometry", crs=C.METRIC_CRS).to_crs("EPSG:4326"),
                  C.SITE_DATA_DIR / f"parks_{slug}.geojson")
    b = gpd.GeoDataFrame({"council": [council]},
                         geometry=[boundary.simplify(5)], crs=C.METRIC_CRS).to_crs("EPSG:4326")
    write_geojson(b, C.SITE_DATA_DIR / f"boundary_{slug}.geojson")
    C.REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    review_path = C.REVIEW_DIR / f"review_{slug}.csv"
    review.to_csv(review_path, index=False)
    print(f"  wrote {review_path.relative_to(C.REPO_ROOT)} ({len(review)} roads to check)")

    counts = out["manager"].value_counts().to_dict()
    km = (r.length.groupby(r["manager"]).sum() / 1000).round(1).to_dict()
    likely_km = round(float(r.length[r["why"] == "likely"].sum()) / 1000, 1)
    print(f"  Segments: {counts}   Length km: {km}   (unknown includes {likely_km} km probably council)")
    return {"council": council, "slug": slug,
            "roads_file": f"data/roads_{slug}.geojson",
            "boundary_file": f"data/boundary_{slug}.geojson",
            "parks_file": f"data/parks_{slug}.geojson",
            "segments": counts, "km": km, "likely_council_km": likely_km}


def shard_key(name):
    """Which street list a name goes in: the first two letters of its first word
    ("Beaconsfield Road" -> "be", "O'Connor Street" -> "oc"), or "0" if it doesn't
    start with a letter. shardKey() in docs/js/app.js must work the same way."""
    first = next(iter(re.findall(r"[a-z0-9]+", re.sub("['\u2019]", "", name.lower()))), "")
    return first[:2] if first[:1].isalpha() else "0"


def write_outlines(areas):
    """One small file with every council's outline, for the first view of the map."""
    parts = []
    for a in areas:
        g = gpd.read_file(C.SITE_DATA_DIR / a["boundary_file"].split("/", 1)[1]).to_crs(C.METRIC_CRS)
        parts.append(gpd.GeoDataFrame({"slug": [a["slug"]]},
                                      geometry=[shapely.union_all(g.geometry.simplify(C.OUTLINE_SIMPLIFY_M).values)],
                                      crs=C.METRIC_CRS))
    write_geojson(pd.concat(parts, ignore_index=True).to_crs("EPSG:4326"),
                  C.SITE_DATA_DIR / "outlines.geojson", decimals=4)


def write_street_index(areas):
    """Street lists for the search box suggestions: one entry per street name and
    suburb, with a point on the longest piece of that street (so picking a
    suggestion lands on the road itself). Split by the first two letters of the
    street name. Built from the road files of every council in areas."""
    best = {}
    for area in areas:
        gdf = gpd.read_file(C.SITE_DATA_DIR / area["roads_file"].split("/", 1)[1])
        gdf = gdf[gdf["name"].fillna("Unnamed road") != "Unnamed road"]
        if gdf.empty:
            continue
        if "suburb" not in gdf.columns:
            gdf["suburb"] = ""
        lengths = gdf.to_crs(C.METRIC_CRS).length
        for name, suburb, geom, length in zip(gdf["name"], gdf["suburb"].fillna(""),
                                              gdf.geometry, lengths):
            key = (name, suburb)
            if key not in best or length > best[key][0]:
                best[key] = (length, geom)
    shards = {}
    for (name, suburb), (length, geom) in sorted(best.items()):
        pt = geom.interpolate(0.5, normalized=True)
        shards.setdefault(shard_key(name), []).append([name, suburb, round(pt.x, 5), round(pt.y, 5)])
    folder = C.SITE_DATA_DIR / "streets"
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob("*.json"):
        if old.stem not in shards:
            old.unlink()
    for key, streets in shards.items():
        (folder / f"{key}.json").write_text(json.dumps(
            {"fields": ["name", "suburb", "lon", "lat"], "streets": streets},
            separators=(",", ":"), ensure_ascii=False))
    total = sum(len(v) for v in shards.values())
    size = sum(f.stat().st_size for f in folder.glob("*.json"))
    print(f"  wrote docs/data/streets/ ({total} streets in {len(shards)} files, {size/1e6:.2f} MB)")


def write_geojson(gdf, path, decimals=C.COORD_DECIMALS):
    path.parent.mkdir(parents=True, exist_ok=True)
    gdf.to_file(path, driver="GeoJSON", COORDINATE_PRECISION=decimals)
    # Leave out empty properties ("") to keep files small; the site treats a
    # missing property the same as an empty one.
    gj = json.loads(path.read_text())
    for f in gj["features"]:
        f["properties"] = {k: v for k, v in f["properties"].items() if v not in ("", None)}
    path.write_text(json.dumps(gj, separators=(",", ":")))
    print(f"  wrote {path.relative_to(C.REPO_ROOT)} ({path.stat().st_size/1e6:.2f} MB)")


def load_parks(folder):
    """Parks and reserves (PARKRES) plus DEECA state forests (PLM25) for one council."""
    parks = gpd.read_file(folder / "parks.geojson")
    parks = (parks.to_crs(C.METRIC_CRS)[["name", "manager", "geometry"]] if len(parks)
             else gpd.GeoDataFrame({"name": [], "manager": []}, geometry=[], crs=C.METRIC_CRS))
    parks["geometry"] = parks.geometry.buffer(0)  # repair any invalid polygons
    # State forests (PLM25) aren't in PARKRES. Add the DEECA-managed ones as extra
    # "parks". PARKRES comes first, so where the two overlap the PARKRES park wins.
    plm = gpd.read_file(folder / "plm25.geojson")
    if len(plm):
        plm = plm.to_crs(C.METRIC_CRS)
        sf = plm[(plm[C.PLM_FOREST_FIELD] == C.PLM_FOREST_VALUE) & (plm["mng_spec"] == "DEECA")]
        sf = gpd.GeoDataFrame({"name": sf["label"].str.strip(), "manager": C.STATE_FOREST_MANAGER},
                              geometry=sf.geometry.buffer(0), crs=C.METRIC_CRS)
        print(f"  State forest polygons (PLM25, DEECA): {len(sf)} in {sf['name'].nunique()} forests")
        parks = pd.concat([parks, sf], ignore_index=True)
    return gpd.GeoDataFrame(parks, geometry="geometry", crs=C.METRIC_CRS)


SHARED = {}   # filled in once per worker process by load_shared()


def load_shared():
    lga = gpd.read_file(C.RAW_DIR / "vicmap_lga.geojson")
    # Council codes, e.g. "356" -> "NILLUMBIK". Vicmap uses these as authority codes for councils.
    # Alpine resorts are left out: they're in the same list but aren't councils.
    SHARED["lga_codes"] = {str(code): name for code, name in
                           zip(lga["lga_code"], lga["lga_name"].str.upper().str.strip())
                           if not any(part in name for part in C.SKIP_NAME_PARTS)}
    SHARED["lga"] = lga
    SHARED["dtp"] = gpd.read_file(C.RAW_DIR / "dtp_managed_roads.geojson").to_crs(C.METRIC_CRS)


def build_one(council):
    """Build one council. Returns what it printed (so councils' messages don't mix) and its details."""
    log = io.StringIO()
    with contextlib.redirect_stdout(log):
        folder = C.council_raw_dir(council)
        roads = gpd.read_file(folder / "roads.geojson").to_crs(C.METRIC_CRS)
        area = build_council(council, SHARED["lga"], SHARED["lga_codes"], roads, SHARED["dtp"],
                             load_parks(folder))
        area["data_downloaded_at"] = json.loads((folder / "meta.json").read_text())["downloaded_at"]
    return log.getvalue(), area


def main():
    args = C.council_args("Build the map files.").parse_args()
    print("Loading council boundaries and DTP Managed Roads...")
    lga = gpd.read_file(C.RAW_DIR / "vicmap_lga.geojson")
    known = sorted(lga["lga_name"].str.upper().str.strip().unique())
    councils = C.pick_councils(args, known)
    if args.list:
        print("\n".join(councils))
        return
    sources = json.loads((C.RAW_DIR / "sources.json").read_text())

    ready = [c for c in councils if (C.council_raw_dir(c) / "meta.json").exists()]
    skipped = [c for c in councils if c not in ready]
    # Councils don't depend on each other, so build several at once, one per processor core.
    built = []
    with ProcessPoolExecutor(min(C.MAX_JOBS, os.cpu_count() or 1), initializer=load_shared) as pool:
        for log, area in pool.map(build_one, ready):
            print(log, end="", flush=True)
            built.append(area)
    if skipped:
        print(f"\nNOT BUILT (not downloaded yet, run 01_download.py first): {', '.join(skipped)}")

    # areas.json lists every council with map files: this run's plus earlier ones.
    meta_path = C.SITE_DATA_DIR / "areas.json"
    old = json.loads(meta_path.read_text())["areas"] if meta_path.exists() else []
    areas = {a["slug"]: a for a in old}
    areas.update({a["slug"]: a for a in built})
    areas = sorted((a for a in areas.values()
                    if (C.SITE_DATA_DIR / a["roads_file"].split("/", 1)[1]).exists()),
                   key=lambda a: a["council"])
    write_street_index(areas)
    write_outlines(areas)
    for stale in ("parks.geojson", "streets.json"):   # older single-file versions
        (C.SITE_DATA_DIR / stale).unlink(missing_ok=True)
    dates = sorted(a["data_downloaded_at"] for a in areas if a.get("data_downloaded_at"))
    meta = {"built_on": date.today().isoformat(),
            # Oldest download among the councils shown, so the date shown is never too new.
            "data_downloaded_at": dates[0] if dates else sources.get("downloaded_at"),
            "method": {"buffer_m": C.BUFFER_M, "state_share_threshold": C.STATE_SHARE_THRESHOLD,
                       "park_share_threshold": C.PARK_SHARE_THRESHOLD, "metric_crs": C.METRIC_CRS},
            "streets_dir": "data/streets/",
            "outlines_file": "data/outlines.geojson",
            "sources": {k: v for k, v in sources.items() if isinstance(v, dict)},
            "areas": areas}
    meta_path.write_text(json.dumps(meta, indent=2))
    print(f"\nwrote docs/data/areas.json ({len(areas)} councils). Done.")


if __name__ == "__main__":
    main()
