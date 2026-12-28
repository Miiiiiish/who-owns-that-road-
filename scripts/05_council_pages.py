"""
Step 5: make a "Who manages roads in ...?" page for each council, a list of them, and sitemap.xml.

    python scripts/05_council_pages.py             every council in docs/data
    python scripts/05_council_pages.py nillumbik   just these (the list and sitemap then cover only these)

People searching Google for "who manages roads in Nillumbik" land on these pages.
publish.yml runs this each time the site is published, after the map files are in place, so
docs/councils/ is never committed. Everything comes from docs/data (roads, outlines,
contacts.json). Needs no extra Python packages.
"""
import argparse
import json
import math
import re
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from datetime import date
from html import escape
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent / "docs"
SITE = "https://whoownsthatroad.com.au/"

# Dials for which roads get listed. Side streets often have a few metres marked "state"
# where they meet a main road, and listing those would be wrong.
MIN_STATE_KM = 0.4       # a road needs at least this much state-managed length ...
MIN_STATE_SHARE = 0.3    # ... and this share of its length (in the same suburbs)
PARTLY_KM = 0.3          # say "part council" when at least this much is the council's ...
PARTLY_SHARE = 0.1       # ... and at least this share
MIN_SUBURB_KM = 0.2      # name a suburb only if this much of the road is in it
MAX_COUNCIL_ROADS = 12   # longest council roads to list
MAX_PARKS = 6
MIN_PARK_KM = 1
NEIGHBOUR_KM = 0.3       # outlines closer than this (at two or more points) are neighbours
SAME_ROAD_KM = 3         # pieces with the same name further apart than this are different roads
# Never listed: unnamed roads, ramps, and toll roads (run by private operators, not the department).
NOT_LISTED = re.compile(r"\b(Ramp|Unnamed|City ?link|East ?link|Burnley Tunnel|Domain Tunnel)\b", re.I)

PARK_MANAGERS = {"DEECA state forest": "DEECA", "Parks Victoria as COM": "Parks Victoria",
                 "Parks Victoria as COM under Forests Act": "Parks Victoria",
                 "Parks Victoria MSA Schedule 4 Third Party Land": "Parks Victoria",
                 "Melbourne Water Corporation": "Melbourne Water",
                 "Committee of Management": "a committee of management",
                 "Water Authority (Not MWC)": "a water authority",
                 "Other Government Authority": "another government authority"}


def load(name):
    return json.loads((DOCS / "data" / name).read_text(encoding="utf-8"))


def km(a, b):
    kx = 111.32 * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110.54)


def lines(geom):
    return [geom["coordinates"]] if geom["type"] == "LineString" else geom["coordinates"]


def length(line):
    return sum(km(a, b) for a, b in zip(line, line[1:]))


def middle(geom):
    """Halfway along the longest piece: the same point the site's own road links use."""
    line = max(lines(geom), key=length)
    left = length(line) / 2
    for a, b in zip(line, line[1:]):
        d = km(a, b)
        if d and d >= left:
            return [a[i] + (b[i] - a[i]) * left / d for i in (0, 1)]
        left -= d
    return line[0]


def short_name(slug):
    return " ".join(w.capitalize() for w in slug.split("_")).replace("Merri Bek", "Merri-bek")


def split_same_name(segs):
    """Separate roads that share a name (there are two Ridge Roads in Nillumbik, 20 km apart)."""
    groups = []   # [(end points, segments)]
    for seg in segs:
        # Rounded to about 500 m, which is close enough here and leaves far fewer points to compare.
        ends = {(round(pt[0] * 200) / 200, round(pt[1] * 200) / 200)
                for line in lines(seg[2]) for pt in (line[0], line[-1])}
        joined, rest = (ends, [seg]), []
        for g in groups:
            if ends & g[0] or any(km(a, b) < SAME_ROAD_KM for a in ends for b in g[0]):
                joined = (joined[0] | g[0], joined[1] + g[1])
            else:
                rest.append(g)
        groups = rest + [joined]
    return [g[1] for g in groups]


def road_lists(slug):
    """State roads, longest council roads and parks, from the council's map file."""
    by_name, parks = defaultdict(list), defaultdict(float)
    for f in load(f"roads_{slug}.geojson")["features"]:
        p = f["properties"]
        size = sum(length(line) for line in lines(f["geometry"]))
        if p["manager"] == "park" and p.get("park") and p.get("park_mgr") and not p.get("check"):
            parks[(p["park"].replace(" (COM)", ""), PARK_MANAGERS.get(p["park_mgr"], p["park_mgr"]))] += size
        if not NOT_LISTED.search(p["name"]):
            by_name[p["name"]].append((p, size, f["geometry"]))

    state, council = [], []
    for name, segs in ((n, part) for n, all_segs in by_name.items() for part in split_same_name(all_segs)):
        def total(kind, suburbs=None):
            out = defaultdict(float)
            for p, size, _ in segs:
                # Sections the site itself flags as uncertain don't count either way.
                if (p["manager"] == kind and not p.get("check") and not p.get("other_council")
                        and (suburbs is None or p.get("suburb") in suburbs)):
                    out[p.get("suburb")] += size
            return out

        def entry(kind, by_suburb, partly):
            best = max((s for s in segs if s[0]["manager"] == kind and not s[0].get("check")
                        and not s[0].get("other_council")), key=lambda s: s[1])
            lon, lat = middle(best[2])
            subs = [s for s, k in sorted(by_suburb.items(), key=lambda x: -x[1]) if s and k >= MIN_SUBURB_KM]
            return {"name": name, "km": sum(by_suburb.values()), "suburbs": subs, "partly": partly,
                    "link": f"/#road={lat:.6f},{lon:.6f}"}

        s, c = total("state"), total("council")
        s_km = sum(s.values())
        c_near = sum(total("council", set(s)).values())
        if s_km >= MIN_STATE_KM and s_km / (s_km + c_near) >= MIN_STATE_SHARE:
            partly = c_near >= PARTLY_KM and c_near / (s_km + c_near) >= PARTLY_SHARE
            state.append(entry("state", s, partly))
        elif sum(c.values()) >= 1 and s_km < 0.1:
            council.append(entry("council", c, False))
    state.sort(key=lambda r: r["name"])
    council = sorted(council, key=lambda r: -r["km"])[:MAX_COUNCIL_ROADS]
    council.sort(key=lambda r: r["name"])
    top = sorted(((k, v) for k, v in parks.items() if v >= MIN_PARK_KM), key=lambda x: -x[1])[:MAX_PARKS]
    return state, council, [k for k, _ in top]


def neighbours(slug):
    def rings(f):
        c = f["geometry"]["coordinates"]
        return [r for poly in ([c] if f["geometry"]["type"] == "Polygon" else c) for r in poly]

    def near(pt, segs):
        kx = 111.32 * math.cos(math.radians(pt[1]))
        for a, b in segs:
            ax, ay = (a[0] - pt[0]) * kx, (a[1] - pt[1]) * 110.54
            dx, dy = (b[0] - a[0]) * kx, (b[1] - a[1]) * 110.54
            n = dx * dx + dy * dy
            t = max(0, min(1, -(ax * dx + ay * dy) / n)) if n else 0
            if math.hypot(ax + t * dx, ay + t * dy) < NEIGHBOUR_KM:
                return True
        return False

    feats = {f["properties"]["slug"]: f for f in load("outlines.geojson")["features"]}
    mine = [s for r in rings(feats[slug]) for s in zip(r, r[1:])]
    xs, ys = [a[0] for a, _ in mine], [a[1] for a, _ in mine]
    pad = 0.01   # about 1 km, so points nowhere near this council are skipped quickly
    west, east, south, north = min(xs) - pad, max(xs) + pad, min(ys) - pad, max(ys) + pad
    out = []
    for other, f in feats.items():
        pts = [p for r in rings(f) for p in r[:-1]
               if west < p[0] < east and south < p[1] < north]
        if other != slug and sum(near(p, mine) for p in pts) >= 2:
            out.append(other)
    return sorted(out)


def contact(c, source, collected):
    def tel(n):
        return f'<a href="tel:{escape(n.replace(" ", ""))}">{escape(n)}</a>'

    def note(n):
        return f" ({escape(n)})" if n else ""

    rows, after, after_note = [], c.get("after_hours_phone"), c.get("after_hours_note")
    if c.get("phone"):
        rows.append(("Phone", tel(c["phone"]) + note(c.get("phone_note"))))
    if after and after == c.get("phone"):
        text = after_note or "same number"
        rows.append(("Urgent, after hours", escape(text[0].upper() + text[1:])))
    elif after:
        rows.append(("Urgent, after hours", tel(after) + note(after_note)))
    if c.get("email"):
        rows.append(("Email", f'<a href="mailto:{escape(c["email"])}">{escape(c["email"])}</a>'))
    if c.get("web"):
        rows.append(("Online", f'<a href="{escape(c["web"])}">{escape(c.get("web_label") or c["web"])}</a>'))
    return ("<dl>" + "".join(f"<dt>{k}</dt><dd>{v}</dd>" for k, v in rows) + "</dl>"
            f'<p class="small">Contact details collected from {source}, {escape(collected)}.</p>')


def road_items(roads):
    out = []
    for r in roads:
        subs = f' <span class="sub">{escape(", ".join(r["suburbs"][:3]))}</span>' if r["suburbs"] else ""
        part = ' <span class="part">Part council</span>' if r["partly"] else ""
        out.append(f'<li><a href="{r["link"]}">{escape(r["name"])}</a>{part}{subs}</li>')
    return "<ul class='roads'>" + "\n".join(out) + "</ul>"


CSS = """
main.page, .site-header .wrap, .site-footer { max-width: 820px; }
.page h2 { font-size: 1.3rem; margin: 0 0 .4rem; }
.page .card { margin-bottom: 1rem; border-left: 6px solid #dde3ea; }
.page .card.state { border-left-color: var(--state); }
.page .card.council { border-left-color: var(--council); }
.page .card.park { border-left-color: var(--park); }
.page .lead { font-size: 1.15rem; }
.page dl { margin: .5rem 0; } .page dt { font-weight: 600; margin-top: .4rem; } .page dd { margin: 0; }
.page h3 { font-size: 1.05rem; margin: 1.1rem 0 .4rem; }
.roads { list-style: none; padding: 0; margin: 0; display: grid; gap: .55rem 1.5rem; }
@media (min-width: 640px) { .roads { grid-template-columns: 1fr 1fr; } }
.roads .sub { display: block; color: var(--muted); font-size: .9rem; }
.roads .part { font-size: .8rem; font-weight: 600; background: #fdf0e1; border: 1px solid var(--council);
  border-radius: 4px; padding: 0 .35rem; white-space: nowrap; }
.site-header a.home { color: #fff; text-decoration: none; }
.site-header .home-line { margin: 0 0 .5rem; font-weight: 600; }
"""


def folder(slug):
    return slug.replace("_", "-")


def shell(title, desc, path, heading, tagline, body, footer):
    """The parts every page shares."""
    home = (DOCS / "index.html").read_text(encoding="utf-8")
    style = re.search(r"css/style\.css\?v=[^\"]+", home).group(0)
    # Same counter as the home page (and off when it's off there), counting this page's address.
    app = (DOCS / "js/app.js").read_text(encoding="utf-8")
    code = re.search(r'var GOATCOUNTER_CODE = "([^"]*)"', app).group(1)
    counter = "" if not code else f"""<script>
if (/^(www\\.)?whoownsthatroad\\.com\\.au$/.test(location.hostname)) {{
  window.goatcounter = {{ path: "/{path}", no_events: true }};
  var s = document.createElement("script");
  s.async = true; s.src = "/vendor/goatcounter/count.js";
  s.setAttribute("data-goatcounter", "https://{code}.goatcounter.com/count");
  document.body.appendChild(s);
}}
</script>"""
    icon = re.search(r'<link rel="icon"[^>]*>', home).group(0)
    return f"""<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)} | Who Owns That Road?</title>
<meta name="description" content="{escape(desc)}">
<link rel="canonical" href="{SITE}{path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Who Owns That Road?">
<meta property="og:title" content="{escape(title)}">
<meta property="og:description" content="{escape(desc)}">
<meta property="og:image" content="{SITE}img/share-preview.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#16386f">
{icon}
<link rel="stylesheet" href="/{style}">
<style>{CSS}</style>
</head>
<body>
<header class="site-header"><div class="wrap">
<p class="home-line"><a class="home" href="/">Who Owns That Road?</a></p>
<h1>{escape(heading)}</h1>
<p class="tagline">{escape(tagline)}</p>
</div></header>
<main class="page">
{body}
</main>
<footer class="site-footer">
{footer}
</footer>
{counter}
</body>
</html>
"""


def page(slug, made):
    contacts = load("contacts.json")
    meta = load("areas.json")
    c, st = contacts["councils"][slug], contacts["state"]
    place, name = short_name(slug), c["name"]
    state, council, parks = road_lists(slug)
    built = date.fromisoformat(meta["data_downloaded_at"][:10])
    built = f"{built.day} {built:%B %Y}"

    title = f"Who manages roads in {place}? Council or state"
    desc = (f"Which roads in {place} are managed by {name} and which by the Victorian Government, "
            "and who to contact about potholes and other problems.")

    park_html = ""
    if parks:
        items = "".join(f"<li>{escape(p.title() if p.isupper() else p)} <span class='sub'>Managed by "
                        f"{escape(m)}</span></li>" for p, m in parks)
        park_html = (f'<section class="card park"><h2>Roads and tracks in parks</h2><p>Roads inside parks and reserves '
                     "are usually looked after by the park manager, not the council. The parks and reserves with the "
                     f"most road length in {escape(place)} are:</p><ul class='roads'>{items}</ul></section>")
    near = ", ".join(f'<a href="/councils/{folder(n)}/">{escape(short_name(n))}</a>' if n in made
                     else escape(short_name(n)) for n in neighbours(slug))

    part = ('"Part council" means the council manages a section too. ' if any(r["partly"] for r in state) else "")
    state_html = (f"<h3>Main state-managed roads</h3>{road_items(state)}<p class='small'>{part}Choose a road to see "
                  "it on the map. Very short sections and toll roads aren't listed.</p>" if state else "")
    council_html = f"<h3>Some of the longer council roads</h3>{road_items(council)}" if council else ""
    near_html = f'<section class="card"><h2>Nearby councils</h2><p>{near}</p></section>' if near else ""

    body = f"""<p class="lead">Most local streets in {escape(place)} are managed by <strong>{escape(name)}</strong>. Many of the main
roads are managed by the <strong>Victorian Government</strong>. Some roads change manager along the way.</p>

<form id="find" class="search card">
<label for="street">Find your road</label>
<div class="search-row"><input id="street" type="search" autocomplete="off" required placeholder="Street name and suburb">
<button type="submit">Search</button></div>
<p class="hint">Opens the map with matching streets.</p>
</form>

<section class="card state"><h2>State-managed roads in {escape(place)}</h2>
<p>Report problems on these roads to the {escape(st["name"])}. It also looks after traffic lights, whoever manages the road.</p>
{contact(st, "the authority's website", contacts["collected"])}
{state_html}</section>

<section class="card council"><h2>Council roads in {escape(place)}</h2>
<p>If a road isn't on the state list above, isn't in a park and isn't private, it's probably the council's.</p>
{contact(c, "council websites and Local Government Victoria", contacts["collected"])}
{council_html}</section>

{park_html}

<section class="card"><h2>If it's dangerous right now</h2>
<p>Phone rather than email, using the numbers above. In an emergency, call 000.</p></section>

{near_html}
<p><a href="/councils/">See every council</a></p>
<script>
document.getElementById("find").addEventListener("submit", function (e) {{
  e.preventDefault();
  location.href = "/#search=" + encodeURIComponent(document.getElementById("street").value.trim());
}});
</script>"""
    footer = f"""<p><strong>This is an independent guide.</strong> It isn't run by {escape(name)} or the Victorian Government.
Road management can change, so check with the authority before relying on it.</p>
<p class="small">Road data &copy; State of Victoria (Vicmap Transport, DTP Managed Roads, PARKRES, PLM25),
<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, downloaded {built}.
<a href="/">Search the map and see all sources</a>.</p>"""
    html = shell(title, desc, f"councils/{folder(slug)}/", f"Who manages roads in {place}?",
                 "Council or state, and who to contact about problems like potholes.", body, footer)
    out = DOCS / "councils" / folder(slug) / "index.html"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    return slug, len(state), len(council), len(parks)


def index_page(slugs):
    items = "".join(f'<li><a href="/councils/{folder(s)}/">{escape(short_name(s))}</a></li>'
                    for s in sorted(slugs, key=short_name))
    body = f"""<p class="lead">Choose a council to see which main roads are state-managed, which are the council's,
and who to contact. Or <a href="/">search the map</a> for one road.</p>
<section class="card"><h2>Councils</h2><ul class="roads">{items}</ul></section>"""
    footer = """<p><strong>This is an independent guide.</strong> It isn't run by any council or the Victorian
Government.</p>"""
    html = shell("Who manages roads in each Victorian council area?",
                 "Find out which roads are managed by the council and which by the Victorian Government, "
                 "council by council, and who to contact.", "councils/",
                 "Who manages roads in your council area?", "Council or state, for every council in Victoria.",
                 body, footer)
    (DOCS / "councils" / "index.html").write_text(html, encoding="utf-8")


def sitemap(slugs):
    paths = ["", "councils/"] + [f"councils/{folder(s)}/" for s in sorted(slugs)]
    (DOCS / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Written by scripts/05_council_pages.py -->\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "".join(f"  <url><loc>{SITE}{p}</loc></url>\n" for p in paths) + "</urlset>\n", encoding="utf-8")


def main():
    p = argparse.ArgumentParser(description="Make the council pages and sitemap.")
    p.add_argument("councils", nargs="*", help="e.g. nillumbik yarra_ranges (default: all)")
    args = p.parse_args()
    known = {a["slug"] for a in load("areas.json")["areas"]} & set(load("contacts.json")["councils"])
    slugs = args.councils or sorted(known)
    unknown = [s for s in slugs if s not in known]
    if unknown:
        sys.exit(f"No map files or contacts for {', '.join(unknown)}. Known: {', '.join(sorted(known))}")
    made = set(slugs)
    with ProcessPoolExecutor() as pool:
        for slug, n_state, n_council, n_parks in pool.map(page, slugs, [made] * len(slugs)):
            print(f"{slug}: {n_state} state roads, {n_council} council roads, {n_parks} parks")
    index_page(slugs)
    sitemap(slugs)
    print(f"{len(slugs)} council pages")


if __name__ == "__main__":
    main()
