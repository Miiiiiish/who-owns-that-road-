"""
Step 2: look inside the raw downloads so we confirm field names instead of guessing.

    python scripts/02_inspect.py

Prints every field in each file, a few example values, and the most common
values of any field that looks like a road authority or council name.
"""
import geopandas as gpd

import config as C

FILES = {
    "Vicmap roads": "vicmap_roads.geojson",
    "Vicmap LGA": "vicmap_lga.geojson",
    "DTP Managed Roads": "dtp_managed_roads.geojson",
}
INTERESTING = ("auth", "lga", "name", "dec_", "class", "type")


def main():
    for label, fname in FILES.items():
        path = C.RAW_DIR / fname
        print("=" * 70)
        if not path.exists():
            print(f"{label}: {fname} not found. Run 01_download.py first.")
            continue
        gdf = gpd.read_file(path)
        print(f"{label}: {len(gdf)} features, CRS {gdf.crs}, geometry {set(gdf.geom_type)}")
        for col in gdf.columns:
            if col == "geometry":
                continue
            sample = gdf[col].dropna().astype(str).head(3).tolist()
            print(f"  {col:32} e.g. {sample}")
        for col in gdf.columns:
            if col != "geometry" and any(k in col.lower() for k in INTERESTING):
                counts = gdf[col].value_counts(dropna=False).head(12)
                if 1 < len(counts) and counts.index.size < len(gdf):
                    print(f"\n  Most common values of {col}:")
                    for v, n in counts.items():
                        print(f"     {n:7}  {v}")


if __name__ == "__main__":
    main()
