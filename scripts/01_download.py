"""
Step 1: download the raw data into data/raw/.

    python scripts/01_download.py

Downloads:
  - Vicmap council (LGA) boundaries for the download box   (Vicmap WFS)
  - Vicmap road lines for the download box                 (Vicmap WFS)
  - Parks and conservation reserves for the download box   (Vicmap WFS, PARKRES)
  - Public land management (state forests) for the box     (Vicmap WFS, PLM25)
  - DTP Managed Roads, statewide                           (DTP open data, GeoJSON)
  - Each dataset's catalogue record (licence, last updated) for attribution

Nothing is changed here; raw files are kept exactly as downloaded.
"""
import json
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

import requests

import config as C

TIMEOUT = 120
PAGE_SIZE = 5000


def get(url, **params):
    r = requests.get(url, params=params or None, headers=C.HTTP_HEADERS, timeout=TIMEOUT)
    r.raise_for_status()
    return r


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


def download_wfs(layer, out_name):
    """Download every feature of a WFS layer inside the download boxes, page by page."""
    features = []
    for box in C.DOWNLOAD_BBOXES:
        features += download_box(layer, box)
    finish(layer, features, out_name)


def download_box(layer, box):
    minx, miny, maxx, maxy = box
    features, start = [], 0
    print(f"  box {box}")
    while True:
        page = get(
            C.VICMAP_WFS_URL,
            service="WFS", version="2.0.0", request="GetFeature",
            typeNames=layer, outputFormat="application/json",
            srsName="EPSG:4326",
            # GeoServer reads "EPSG:4326" as longitude,latitude order.
            bbox=f"{minx},{miny},{maxx},{maxy},EPSG:4326",
            count=PAGE_SIZE, startIndex=start,
        ).json()
        batch = page.get("features", [])
        features += batch
        print(f"  {layer}: {len(features)} features so far")
        if len(batch) < PAGE_SIZE:
            break
        start += PAGE_SIZE
    return features


def finish(layer, features, out_name):
    if not features:
        sys.exit(f"No features returned for {layer}. If the box is right, the "
                 "server may be reading the bbox as lat,lon. Swap the order to test.")
    # Paging without a sort order can repeat a feature across pages; drop repeats.
    seen, unique = set(), []
    for f in features:
        key = f.get("id") or json.dumps(f["properties"], sort_keys=True)
        if key not in seen:
            seen.add(key)
            unique.append(f)
    if len(unique) != len(features):
        print(f"  removed {len(features) - len(unique)} repeated features")
    features = unique
    out = C.RAW_DIR / out_name
    out.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
    print(f"  saved {out.relative_to(C.REPO_ROOT)}")


def ckan_record(api_url, dataset_id):
    return get(api_url, id=dataset_id).json()["result"]


def download_dtp_managed_roads(sources):
    print("Finding DTP Managed Roads GeoJSON via the DTP open data API...")
    rec = ckan_record(C.DTP_CKAN_API, C.DTP_DATASET_ID)
    geo = [r for r in rec["resources"] if "geojson" in (r.get("format") or "").lower()]
    if not geo:
        fmts = [(r.get("name"), r.get("format"), r.get("url")) for r in rec["resources"]]
        sys.exit(f"No GeoJSON resource found. Resources are: {fmts}")
    res = geo[0]
    print(f"  resource: {res.get('name')}  {res['url']}")
    data = get(res["url"]).content
    (C.RAW_DIR / "dtp_managed_roads.geojson").write_bytes(data)
    print(f"  saved data/raw/dtp_managed_roads.geojson ({len(data)/1e6:.1f} MB)")
    sources["dtp_managed_roads"] = summarise(rec, res["url"])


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
    C.RAW_DIR.mkdir(parents=True, exist_ok=True)
    sources = {"downloaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    check_wfs_layers()
    print("Downloading council boundaries...")
    download_wfs(C.VICMAP_LGA_LAYER, "vicmap_lga.geojson")
    print("Downloading parks and reserves...")
    download_wfs(C.VICMAP_PARK_LAYER, "parkres.geojson")
    print("Downloading public land management (state forests)...")
    download_wfs(C.VICMAP_PLM_LAYER, "plm25.geojson")
    print("Downloading Vicmap road lines (can take a few minutes)...")
    download_wfs(C.VICMAP_ROAD_LAYER, "vicmap_roads.geojson")
    download_dtp_managed_roads(sources)
    print("Reading licence details from DataVic...")
    datavic_records(sources)
    (C.RAW_DIR / "sources.json").write_text(json.dumps(sources, indent=2))
    print("Done. Next: python scripts/02_inspect.py")


if __name__ == "__main__":
    main()
