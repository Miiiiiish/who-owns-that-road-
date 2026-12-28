"""
Step 4: check the built map files before they're published.

    python scripts/04_check.py                        check what's in docs/data
    python scripts/04_check.py --all                  also insist on every council in Victoria
    python scripts/04_check.py --previous old.json    also compare with an earlier areas.json

Stops with an error (so GitHub Actions doesn't publish) when:
  - a council or one of its files is missing, empty or unreadable
  - a council's road length moved by more than MAX_COUNCIL_CHANGE since last time
  - statewide state-managed road length moved by more than MAX_STATE_CHANGE
  - the site is getting too big for GitHub Pages
A government dataset that arrives half empty looks like a normal, successful
download. Comparing with last time is what catches it.
"""
import argparse
import json
import os
import sys

import config as C

MAX_COUNCIL_CHANGE = 0.15   # 15% of one council's road km
MAX_STATE_CHANGE = 0.05     # 5% of all state road km
MAX_SITE_MB = 900           # GitHub Pages' limit is 1 GB


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        problems.append(f"can't read {path.name}: {type(e).__name__}")
        return None


def site_file(name):
    return C.SITE_DATA_DIR / name.split("/", 1)[1]


def moved(new, old):
    return abs(new - old) / old if old else 0


problems, rows = [], []


def main():
    p = argparse.ArgumentParser(description="Check the map files before publishing.")
    p.add_argument("--all", action="store_true", help="every Victorian council must be there")
    p.add_argument("--previous", help="areas.json from the last published build")
    args = p.parse_args()

    meta = load(C.SITE_DATA_DIR / "areas.json")
    contacts = load(C.SITE_DATA_DIR / "contacts.json")
    if not meta or not contacts:
        sys.exit("\n".join(problems))
    areas = {a["slug"]: a for a in meta["areas"]}

    if args.all:
        lga = json.loads((C.RAW_DIR / "vicmap_lga.geojson").read_text())
        names = {f["properties"]["lga_name"].upper().strip() for f in lga["features"]}
        want = {C.slug(n) for n in names if not any(part in n for part in C.SKIP_NAME_PARTS)}
        if want - set(areas):
            problems.append(f"councils missing: {', '.join(sorted(want - set(areas)))}")

    outlines = load(site_file(meta["outlines_file"]))
    if outlines and {f["properties"]["slug"] for f in outlines["features"]} != set(areas):
        problems.append("outlines.geojson doesn't match the councils in areas.json")
    if len(list(site_file(meta["streets_dir"]).glob("*.json"))) < 50:
        problems.append("hardly any street search files")

    previous = {}
    if args.previous:
        with open(args.previous, encoding="utf-8") as f:
            previous = {a["slug"]: a for a in json.load(f)["areas"]}

    for slug, a in sorted(areas.items()):
        roads = load(site_file(a["roads_file"]))
        load(site_file(a["parks_file"]))
        load(site_file(a["boundary_file"]))
        if roads is not None and not roads["features"]:
            problems.append(f"{slug}: no roads")
        total = sum(a["km"].values())
        if slug in previous:
            before = sum(previous[slug]["km"].values())
            if moved(total, before) > MAX_COUNCIL_CHANGE:
                problems.append(f"{slug}: road length went from {before:,.0f} to {total:,.0f} km")
        rows.append((a["council"].title(), total, a["km"].get("state", 0),
                     a["km"].get("unknown", 0) / total if total else 0,
                     site_file(a["roads_file"]).stat().st_size / 1e6 if roads else 0,
                     "yes" if slug in contacts["councils"] else "**no**"))

    # Same councils only, so adding councils doesn't look like a change.
    both = set(areas) & set(previous)
    now, before = (sum(d[s]["km"].get("state", 0) for s in both) for d in (areas, previous))
    if moved(now, before) > MAX_STATE_CHANGE:
        problems.append(f"state roads went from {before:,.0f} to {now:,.0f} km")

    size = sum(f.stat().st_size for f in C.SITE_DATA_DIR.rglob("*") if f.is_file()) / 1e6
    if size > MAX_SITE_MB:
        problems.append(f"map files are {size:,.0f} MB; GitHub Pages allows 1 GB")

    report = [f"**{len(areas)} councils, {size:,.0f} MB of map files.**", ""]
    report += [f"- PROBLEM: {x}" for x in problems] or ["All checks passed."]
    report += ["", "| Council | Road km | State km | Unknown | File MB | Contacts |",
               "|---|---|---|---|---|---|"]
    report += [f"| {n} | {t:,.0f} | {s:,.0f} | {u:.0%} | {mb:.1f} | {c} |" for n, t, s, u, mb, c in rows]
    text = "\n".join(report)
    print(text)
    # On GitHub Actions, also show it on the run's summary page.
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(text + "\n")
    if problems:
        sys.exit(f"\n{len(problems)} problem(s) found, so this build shouldn't be published.")


if __name__ == "__main__":
    main()
