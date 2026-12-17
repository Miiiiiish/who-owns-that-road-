/*
  Who Owns That Road? — browser code.

  What happens:
  1. Load data/areas.json (which councils are built) and data/contacts.json.
  2. For each council, draw its boundary and its roads, coloured by manager.
  3. Tapping a road, or searching an address, fills in the "Road details" panel.

  Address search uses Nominatim (OpenStreetMap). Its usage policy asks for no
  more than one request per second and no search-as-you-type, so we only
  search when the form is submitted.
*/
(function () {
  "use strict";

  var COLOURS = { state: "#1f4e9c", council: "#e07b00", unknown: "#7a7a7a" };
  var WEIGHTS = { state: 5, council: 3, unknown: 2 };
  var NEAREST_ROAD_MAX_M = 200;
  var NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
  // Rough box around Victoria (west, north, east, south) so searches stay in Victoria.
  var VIC_VIEWBOX = "140.9,-33.9,150.1,-39.3";

  var areas = [];      // [{ council, slug, boundary (GeoJSON), roadsLayer, roadFeatures }]
  var contacts = null;
  var selectedLayer = null;
  var searchMarker = null;

  var resultEl = document.getElementById("result");

  // ---------------------------------------------------------------- map
  var map = L.map("map", { preferCanvas: true }).setView([-37.65, 145.2], 11);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  // Canvas renderer with a generous tap tolerance, so thin lines are easy to hit on a phone.
  var renderer = L.canvas({ tolerance: 10 });

  function styleFor(feature) {
    var m = feature.properties.manager;
    return { color: COLOURS[m] || "#888", weight: WEIGHTS[m] || 3, opacity: 0.9,
             dashArray: m === "unknown" ? "4 4" : null };
  }

  // ---------------------------------------------------------------- loading
  function getJSON(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error(url + " returned " + r.status);
      return r.json();
    });
  }

  Promise.all([getJSON("data/areas.json"), getJSON("data/contacts.json")])
    .then(function (res) {
      var meta = res[0];
      contacts = res[1];
      showDataDate(meta);
      return Promise.all(meta.areas.map(loadArea));
    })
    .then(function () {
      document.getElementById("coverage-list").textContent =
        areas.map(function (a) { return councilName(a.slug); }).join(", ");
      var b = L.latLngBounds([]);
      areas.forEach(function (a) { b.extend(a.boundaryLayer.getBounds()); });
      if (b.isValid()) map.fitBounds(b);
    })
    .catch(function (err) {
      console.error(err);
      setResult("<h2>Road details</h2><p class='notice'>Sorry, the map data didn't load. " +
                "Please try again later.</p>");
    });

  function loadArea(area) {
    return Promise.all([getJSON(area.boundary_file), getJSON(area.roads_file)])
      .then(function (res) {
        var boundary = res[0], roads = res[1];
        var boundaryLayer = L.geoJSON(boundary, {
          style: { color: "#6a3d9a", weight: 3, opacity: 0.5, fill: false },
          interactive: false
        }).addTo(map);
        var roadsLayer = L.geoJSON(roads, {
          renderer: renderer,
          style: styleFor,
          onEachFeature: function (feature, layer) {
            feature.properties._area = area.slug;
            layer.on("click", function () { selectRoad(layer); });
          }
        }).addTo(map);
        areas.push({
          slug: area.slug, boundary: boundary, boundaryLayer: boundaryLayer,
          roadsLayer: roadsLayer
        });
      });
  }

  function showDataDate(meta) {
    var el = document.getElementById("data-date");
    if (meta.data_downloaded_at) {
      el.textContent = "Road data downloaded " + meta.data_downloaded_at.slice(0, 10) +
        ", map files built " + meta.built_on + ".";
    }
  }

  // ---------------------------------------------------------------- results panel
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function setResult(html) {
    resultEl.innerHTML = html;
  }

  function councilName(slug) {
    var c = contacts && contacts.councils[slug];
    if (c) return c.name;
    // No contact entry yet (e.g. a neighbouring council): "yarra_ranges" -> "Yarra Ranges council"
    return slug.split("_").map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); })
      .join(" ") + " council";
  }

  function contactHtml(c) {
    if (!c) {
      return "<p class='notice'>We don't have checked contact details for this authority yet.</p>";
    }
    var rows = "";
    if (c.phone) {
      rows += "<dt>Phone</dt><dd><a href='tel:" + esc(c.phone.replace(/\s/g, "")) + "'>" +
        esc(c.phone) + "</a>" + (c.phone_note ? " (" + esc(c.phone_note) + ")" : "") + "</dd>";
    }
    if (c.email) {
      rows += "<dt>Email</dt><dd><a href='mailto:" + esc(c.email) + "'>" + esc(c.email) + "</a></dd>";
    }
    if (c.web) {
      rows += "<dt>Online</dt><dd><a href='" + esc(c.web) + "' target='_blank' rel='noopener'>" +
        esc(c.web_label || c.web) + "</a></dd>";
    }
    var warn = c.verified ? "" :
      "<p class='notice'>These contact details haven't been checked yet. Please confirm them on the " +
      "<a href='" + esc(c.source_url) + "' target='_blank' rel='noopener'>authority's website</a>.</p>";
    return "<dl>" + rows + "</dl>" + warn;
  }

  function showRoad(props, intro) {
    var head = "<h2>Road details</h2>" + (intro || "") +
      "<p class='road-name'>" + esc(props.name) + "</p>";

    if (props.manager === "unknown") {
      setResult(head +
        "<p class='manager unknown'>Managed by: not on the public road lists we use</p>" +
        "<p>This is often a track in a park or forest, a private road or driveway, or a new street that " +
        "hasn't been added to the official lists yet. It may be managed by Parks Victoria, Melbourne Water, " +
        "a private owner or the council.</p>" +
        "<h3>Who to contact</h3><p>Start with " + esc(councilName(props._area)) +
        ". If it isn't theirs, they can usually tell you who manages it.</p>" +
        contactHtml(contacts.councils[props._area]));
      return;
    }

    var isState = props.manager === "state";
    var councilSlug = props.other_council || props._area;  // boundary roads can belong to the neighbour
    var who = isState ? contacts.state : contacts.councils[councilSlug];
    var whoName = isState ? "Victorian Government (" + contacts.state.name + ")" : councilName(councilSlug);
    var unsure = "";
    if (props.other_council) {
      unsure = "<p class='notice'>This is a boundary road. Vicmap records it as managed by the neighbouring council, " +
        esc(councilName(props.other_council)) + ", rather than " + esc(councilName(props._area)) + ".</p>";
    } else if (props.check === "disagree") {
      unsure = "<p class='notice'>The official datasets disagree about this section. The Department of Transport " +
        "and Planning lists it as a state road, but Vicmap lists it as a " + esc(councilName(props._area)) +
        " road. Either authority should be able to redirect you.</p>";
    } else if (props.check === "borderline") {
      unsure = "<p class='notice'>This section is close to where state and council roads meet, so it may be shown wrongly. " +
        "If in doubt, contact the council and they can redirect you.</p>";
    }
    setResult(head +
      "<p class='manager " + (isState ? "state" : "council") + "'>Managed by: " + esc(whoName) + "</p>" +
      unsure +
      "<h3>Who to contact</h3>" + contactHtml(who)
    );
  }

  function selectRoad(layer, intro) {
    if (selectedLayer) selectedLayer.setStyle(styleFor(selectedLayer.feature));
    selectedLayer = layer;
    layer.setStyle({ color: "#000", weight: 7 });
    layer.bringToFront();
    showRoad(layer.feature.properties, intro);
  }

  // ---------------------------------------------------------------- geometry helpers
  // Is a [lon, lat] point inside a GeoJSON Polygon or MultiPolygon? (ray casting)
  function inRing(pt, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > pt[1]) !== (yj > pt[1]) &&
          pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inPolygon(pt, rings) {
    if (!inRing(pt, rings[0])) return false;
    for (var k = 1; k < rings.length; k++) if (inRing(pt, rings[k])) return false; // holes
    return true;
  }
  function inGeoJSON(pt, gj) {
    var feats = gj.type === "FeatureCollection" ? gj.features : [gj];
    return feats.some(function (f) {
      var g = f.geometry || f;
      if (g.type === "Polygon") return inPolygon(pt, g.coordinates);
      if (g.type === "MultiPolygon") return g.coordinates.some(function (p) { return inPolygon(pt, p); });
      return false;
    });
  }

  // Distance in metres from a point to a line segment, using a flat approximation
  // (accurate to well under 1% over a few hundred metres).
  function distToSegment(p, a, b) {
    var kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 110540;
    var ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky;
    var bx = (b.lng - p.lng) * kx, by = (b.lat - p.lat) * ky;
    var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    var t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    var x = ax + t * dx, y = ay + t * dy;
    return Math.sqrt(x * x + y * y);
  }

  function nearestRoad(latlng, area) {
    var best = null, bestD = Infinity;
    area.roadsLayer.eachLayer(function (layer) {
      if (!layer.getLatLngs) return;  // skip anything that isn't a line
      var lines = layer.getLatLngs();
      if (lines.length && !Array.isArray(lines[0])) lines = [lines]; // LineString -> [[...]]
      lines.forEach(function (line) {
        for (var i = 1; i < line.length; i++) {
          var d = distToSegment(latlng, line[i - 1], line[i]);
          if (d < bestD) { bestD = d; best = layer; }
        }
      });
    });
    return best && bestD <= NEAREST_ROAD_MAX_M ? { layer: best, metres: bestD } : null;
  }

  // ---------------------------------------------------------------- address search
  var form = document.getElementById("search-form");
  var input = document.getElementById("address");
  var button = form.querySelector("button");

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var q = input.value.trim();
    if (!q) return;
    button.disabled = true;
    setResult("<h2>Road details</h2><p>Searching…</p>");

    var url = NOMINATIM_URL + "?format=jsonv2&limit=1&countrycodes=au&bounded=1" +
      "&viewbox=" + VIC_VIEWBOX + "&q=" + encodeURIComponent(q);

    fetch(url, { headers: { "Accept-Language": "en-AU" } })
      .then(function (r) {
        if (!r.ok) throw new Error("Nominatim returned " + r.status);
        return r.json();
      })
      .then(function (results) {
        button.disabled = false;
        if (!results.length) {
          setResult("<h2>Road details</h2><p>We couldn't find that address. Try adding the suburb, " +
                    "or tap the road on the map instead.</p>");
          return;
        }
        handleFound(results[0]);  // outside the catch below, so our own bugs aren't hidden
      }, function (err) {
        console.error(err);
        button.disabled = false;
        setResult("<h2>Road details</h2><p class='notice'>The address search isn't responding right now. " +
                  "You can still tap a road on the map.</p>");
      });
  });

  function handleFound(place) {
    var latlng = L.latLng(+place.lat, +place.lon);
    if (searchMarker) map.removeLayer(searchMarker);
    searchMarker = L.marker(latlng, { title: place.display_name }).addTo(map);
    map.setView(latlng, 17);

    var found = "<p class='small'>Showing results for: " + esc(place.display_name) + "</p>";
    var area = areas.find(function (a) { return inGeoJSON([latlng.lng, latlng.lat], a.boundary); });
    if (!area) {
      setResult("<h2>Road details</h2>" + found +
        "<p>That address is outside the area this site covers so far (" +
        esc(document.getElementById("coverage-list").textContent) +
        "). More councils are coming.</p>");
      return;
    }
    var hit = nearestRoad(latlng, area);
    if (!hit) {
      setResult("<h2>Road details</h2>" + found +
        "<p>We couldn't find a road close to that point. Tap the road on the map instead.</p>");
      return;
    }
    selectRoad(hit.layer, found +
      "<p class='small'>Nearest road to that address. If it's not the road you meant, tap the right one on the map.</p>");
    resultEl.focus();
  }
})();
