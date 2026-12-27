"""
Step 1: download the raw data into data/raw/.

    python scripts/01_download.py                       councils listed in config.py
    python scripts/01_download.py --councils "WYNDHAM,MELTON"
    python scripts/01_download.py --all                 every council in Victoria
    python scripts/01_download.py --list                just print the council names

Add --refresh to download again councils that were already downloaded
(otherwise they're skipped, so a run that stopped halfway carries on where it
left off).

Downloads:
  - Vicmap council (LGA) boundaries for all of Victoria          (Vicmap WFS)
  - DTP Managed Roads, statewide                                  (DTP open data, GeoJSON)
  - For each council, inside a box around it:
      road lines (Vicmap), parks and reserves (PARKRES),
      public land management for state forests (PLM25)
  - Each dataset's catalogue record (licence, last updated) for attribution

Raw files are kept exactly as downloaded:
  data/raw/vicmap_lga.geojson, data/raw/dtp_managed_roads.geojson, data/raw/sources.json
  data/raw/councils/<council>/roads.geojson, parks.geojson, plm25.geojson, meta.json
"""
import json
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

import requests

import config as C

TIMEOUT = 180
PAGE_SIZE = 5000
LGA_PAGE_SIZE = 10      # council outlines are very detailed; big pages time out
RETRIES = 5             # the government server sometimes returns 502/504 errors


def get(url, as_json=False, **params):
    """GET with retries: waits 15 s, 30 s, 60 s ... between attempts when the server
    errors, times out, cuts a reply short or sends back something that isn't JSON."""
    for attempt in range(RETRIES):
        try:
            r = requests.get(url, params=params or None, headers=C.HTTP_HEADERS, timeout=TIMEOUT)
            if r.status_code < 500:
                r.raise_for_status()
                return r.json() if as_json else r
            problem = f"server error {r.status_code}"
        except (requests.ConnectionError, requests.Timeout,
                requests.exceptions.ChunkedEncodingError, ValueError) as e:
            # ValueError covers a reply that was cut off or isn't valid JSON.
            problem = type(e).__name__
        wait = 15 * 2 ** attempt
        print(f"    {problem}; trying again in {wait} s ({attempt + 1}/{RETRIES})")
        time.sleep(wait)
    sys.exit(f"The server at {url} isn't responding properly. Try again later; "
             "councils already downloaded are kept.")


def check_wfs_layers():
    """Make sure the layer names in config.py exist on the server."""
    print("Checking Vicmap WFS layer names...")
    xml = get(C.VICMAP_WFS_URL, service="WFS", request="GetCapabilities", version="2.0.0").content
    names = [el.text for el in ET.fromstring(xml).iter() if el.tag.endswith("}Name") and el.text]
    (C.RAW_DIR / "vicmap_wfs_layer_names.txt").write_text("\n".join(sorted(set(names))))
    ok = True
    for wanted in (C.VICMAP_ROAD_LAYER, C.VICMAP_LGA_LAYER, C.VICMAP_PARK_LAYER, C.VICMAP_PLM_LAYER):
        if wanted in names:
            print(f"  OK   {wanted}")
            continue
        ok = False
        key = wanted.split(":")[-1].split("_")[0]
        close = [n for n in names if key.lower() in n.lower()]
        print(f"  MISSING {wanted}. Layers containing '{key}':")
        for n in close[:40]:
            print(f"     {n}")
    if not ok:
        sys.exit("Fix the layer names in scripts/config.py, then run again. "
                 "Full list saved to data/raw/vicmap_wfs_layer_names.txt")


def download_wfs(layer, box=None, page_size=PAGE_SIZE):
    """Every feature of a WFS layer (inside the box, if given), page by page, without repeats."""
    features, start = [], 0
    while True:
        params = dict(service="WFS", version="2.0.0", request="GetFeature",
                      typeNames=layer, outputFormat="application/json", srsName="EPSG:4326",
                      count=page_size, startIndex=start)
        if box:
            # GeoServer reads "EPSG:4326" as longitude,latitude order.
            params["bbox"] = "{},{},{},{},EPSG:4326".format(*box)
        batch = get(C.VICMAP_WFS_URL, as_json=True, **params).get("features", [])
        features += batch
        print(f"    {layer}: {len(features)} features so far")
        if len(batch) < page_size:
            break
        start += page_size
    # Paging without a sort order can repeat a feature across pages; drop repeats.
    seen, unique = set(), []
    for f in features:
        key = f.get("id") or json.dumps(f["properties"], sort_keys=True)
        if key not in seen:
            seen.add(key)
            unique.append(f)
    return unique


def save(features, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
    print(f"    saved {path.relative_to(C.REPO_ROOT)} ({len(features)} features)")


def download_lgas(refresh):
    path = C.RAW_DIR / "vicmap_lga.geojson"
    if path.exists() and not refresh and C.lga_file_is_statewide(path):
        print("Council boundaries: already downloaded (use --refresh to update)")
        return json.loads(path.read_text())["features"]
    print("Downloading council boundaries for all of Victoria (slow: they're very detailed)...")
    feats = download_wfs(C.VICMAP_LGA_LAYER, page_size=LGA_PAGE_SIZE)
    if not feats:
        sys.exit("No council boundaries returned.")
    save(feats, path)
    return feats


def council_boxes(lga_features):
    """{COUNCIL NAME: (min lon, min lat, max lon, max lat)} with a small margin."""
    def walk(coords):
        if isinstance(coords[0], (int, float)):
            yield coords
        else:
            for c in coords:
                yield from walk(c)
    boxes = {}
    for f in lga_features:
        name = f["properties"]["lga_name"].upper().strip()
        pts = list(walk(f["geometry"]["coordinates"]))
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        b = boxes.get(name, (180, 90, -180, -90))
        boxes[name] = (min(b[0], min(xs)), min(b[1], min(ys)), max(b[2], max(xs)), max(b[3], max(ys)))
    m = C.BOX_MARGIN_DEG
    return {k: (round(a - m, 4), round(b - m, 4), round(c + m, 4), round(d + m, 4))
            for k, (a, b, c, d) in boxes.items()}


def download_council(council, box, refresh):
    folder = C.council_raw_dir(council)
    meta_path = folder / "meta.json"
    if meta_path.exists() and not refresh:
        print(f"  {council}: already downloaded (use --refresh to update)")
        return
    print(f"  {council}: box {box}")
    for layer, name in ((C.VICMAP_ROAD_LAYER, "roads"), (C.VICMAP_PARK_LAYER, "parks"),
                        (C.VICMAP_PLM_LAYER, "plm25")):
        save(download_wfs(layer, box), folder / f"{name}.geojson")
    # Written last: its presence means this council downloaded completely.
    meta_path.write_text(json.dumps({
        "council": council, "box": box,
        "downloaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}, indent=2))


def ckan_record(api_url, dataset_id):
    return get(api_url, as_json=True, id=dataset_id)["result"]


def download_dtp_managed_roads(sources, refresh):
    path = C.RAW_DIR / "dtp_managed_roads.geojson"
    print("Finding DTP Managed Roads GeoJSON via the DTP open data API...")
    rec = ckan_record(C.DTP_CKAN_API, C.DTP_DATASET_ID)
    geo = [r for r in rec["resources"] if "geojson" in (r.get("format") or "").lower()]
    if not geo:
        fmts = [(r.get("name"), r.get("format"), r.get("url")) for r in rec["resources"]]
        sys.exit(f"No GeoJSON resource found. Resources are: {fmts}")
    res = geo[0]
    sources["dtp_managed_roads"] = summarise(rec, res["url"])
    if path.exists() and not refresh:
        print("  already downloaded (use --refresh to update)")
        return
    print(f"  resource: {res.get('name')}  {res['url']}")
    data = get(res["url"]).content
    path.write_bytes(data)
    print(f"  saved data/raw/dtp_managed_roads.geojson ({len(data)/1e6:.1f} MB)")


def summarise(rec, url):
    return {
        "title": rec.get("title"),
        "organisation": (rec.get("organization") or {}).get("title"),
        "licence": rec.get("license_title"),
        "licence_url": rec.get("license_url"),
        "metadata_modified": rec.get("metadata_modified"),
        "download_url": url,
    }


def datavic_records(sources):
    """Licence details for the Vicmap layers, from DataVic. Not fatal if it fails."""
    api = "https://discover.data.vic.gov.au/api/3/action/package_show"
    for key, slug in {
        "vicmap_road": "vicmap-transport-road-line",
        "vicmap_lga": "vicmap-admin-local-government-area-lga-polygon-aligned-to-property",
        "parkres": "parks-and-conservation-reserves-parkres",
        "plm25": "public-land-management-plm25",
    }.items():
        try:
            sources[key] = summarise(ckan_record(api, slug), C.VICMAP_WFS_URL)
            print(f"  {key}: licence = {sources[key]['licence']}")
        except Exception as e:  # noqa: BLE001
            print(f"  WARNING: couldn't read DataVic record '{slug}': {e}")


def main():
    args = C.council_args("Download raw data.").parse_args()
    C.RAW_DIR.mkdir(parents=True, exist_ok=True)
    sources_path = C.RAW_DIR / "sources.json"
    sources = json.loads(sources_path.read_text()) if sources_path.exists() else {}

    check_wfs_layers()
    lgas = download_lgas(args.refresh)
    boxes = council_boxes(lgas)
    councils = C.pick_councils(args, sorted(boxes))
    if args.list:
        print("\n".join(councils))
        return
    download_dtp_managed_roads(sources, args.refresh)
    print("Reading licence details from DataVic...")
    datavic_records(sources)
    sources["downloaded_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    sources_path.write_text(json.dumps(sources, indent=2))

    print(f"Downloading roads, parks and state forests for {len(councils)} council(s)...")
    for i, council in enumerate(councils, 1):
        print(f"[{i}/{len(councils)}]", end="")
        download_council(council, boxes[council], args.refresh)
    print("Done. Next: python scripts/03_build.py (same council options)")


if __name__ == "__main__":
    main()
