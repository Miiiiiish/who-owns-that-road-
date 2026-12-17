/*
  Who Owns That Road? — browser code.

  What happens:
  1. Load data/areas.json (which councils are built) and data/contacts.json.
  2. For each council, draw its boundary and its roads, coloured by manager.
  3. Tapping a road, searching an address, or "Use my location" fills in the
     "Road details" panel, including a prefilled problem report.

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
  var accuracyCircle = null;
  // The point the person is asking about, used in the problem report:
  // { latlng, source: "map" | "search" | "gps", label, accuracy }
  var currentPoint = null;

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
            layer.on("click", function (e) {
              currentPoint = { latlng: e.latlng, source: "map" };
              selectRoad(layer);
            });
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
        contactHtml(contacts.councils[props._area]) +
        reportHtml(contacts.councils[props._area]));
      wireReport(props, contacts.councils[props._area], true);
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
      "<h3>Who to contact</h3>" + contactHtml(who) +
      reportHtml(who)
    );
    wireReport(props, who, !!(props.other_council || props.check));
  }

  // ---------------------------------------------------------------- prefilled problem report
  // Nothing is sent by this site: "Email" opens the person's own email app with
  // the details filled in, and "Copy" puts the same text on their clipboard for
  // pasting into an online form.
  function reportHtml(who) {
    if (!who) return "";
    var html = "<h3>Report a problem</h3>" +
      "<label for='problem' class='field-label'>What's the problem? (optional)</label>" +
      "<textarea id='problem' rows='3' placeholder='e.g. large pothole in the left lane, about 30 cm wide'></textarea>" +
      "<div class='report-actions'>";
    if (who.email) {
      html += "<a id='email-report' class='button' href='#'>Email " + esc(who.name) + "</a>";
    }
    html += "<button type='button' id='copy-report' class='button secondary'>Copy report details</button></div>" +
      "<p id='copy-status' class='small' aria-live='polite'></p>";
    if (!who.email && who.web) {
      html += "<p class='small'>Copy the details, then paste them into the " +
        "<a href='" + esc(who.web) + "' target='_blank' rel='noopener'>" + esc(who.web_label || "online form") +
        "</a>. For urgent hazards, phone " + esc(who.phone) + ".</p>";
    } else {
      html += "<p class='small'>Opens your own email app with the road and location filled in. " +
        "Nothing is sent until you press send, so you can add a photo first.</p>";
    }
    return html;
  }

  function reportPoint(props) {
    if (currentPoint) return currentPoint;
    // Fallback: middle of the selected road
    return { latlng: selectedLayer.getCenter(), source: "map" };
  }

  function buildReport(props, unsure) {
    var pt = reportPoint(props);
    var lat = pt.latlng.lat.toFixed(5), lng = pt.latlng.lng.toFixed(5);
    var where = props.name + (props.suburb ? ", " + props.suburb : "");
    var desc = (document.getElementById("problem") || {}).value || "";
    var source = {
      map: "point I selected on a map",
      search: "searched address: " + (pt.label || ""),
      gps: "my phone's location" + (pt.accuracy ? ", accurate to about " + Math.round(pt.accuracy) + " m" : "")
    }[pt.source];
    var lines = [
      "Hello,",
      "",
      "I'd like to report a problem on " + where + ".",
      "",
      "Problem: " + (desc.trim() || "[please describe, e.g. pothole, damaged sign, fallen tree]"),
      "",
      "Location: " + lat + ", " + lng + " (" + source + ")",
      "Map: https://www.google.com/maps/search/?api=1&query=" + lat + "," + lng,
      "",
      "Nearest address or landmark: ",
      "My name and phone (optional): ",
      ""
    ];
    if (unsure) {
      lines.push("I wasn't completely sure who manages this road, so please pass this on if it isn't yours.", "");
    }
    lines.push("Thanks.", "", "(Road found using Who Owns That Road?, " + location.origin + location.pathname + ")");
    return { subject: "Road problem: " + where, body: lines.join("\n") };
  }

  function wireReport(props, who, unsure) {
    var emailLink = document.getElementById("email-report");
    var copyBtn = document.getElementById("copy-report");
    var problem = document.getElementById("problem");
    if (!copyBtn) return;

    function updateEmail() {
      if (!emailLink) return;
      var r = buildReport(props, unsure);
      emailLink.href = "mailto:" + who.email + "?subject=" + encodeURIComponent(r.subject) +
        "&body=" + encodeURIComponent(r.body);
    }
    updateEmail();
    problem.addEventListener("input", updateEmail);

    copyBtn.addEventListener("click", function () {
      var r = buildReport(props, unsure);
      var text = r.subject + "\n\n" + r.body;
      var status = document.getElementById("copy-status");
      copyText(text).then(function () {
        status.textContent = "Copied. Paste it into the email or online form.";
      }, function () {
        status.textContent = "Couldn't copy automatically. Please select and copy the text below.";
        var ta = document.createElement("textarea");
        ta.value = text; ta.rows = 10; ta.readOnly = true;
        status.after(ta); ta.select();
      });
    });
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return Promise.reject(new Error("Clipboard not available"));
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
  var button = form.querySelector("button[type=submit]");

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
        // outside the error handler below, so our own bugs aren't hidden
        var place = results[0];
        handlePoint(L.latLng(+place.lat, +place.lon), {
          source: "search", label: place.display_name, what: "address",
          intro: "<p class='small'>Showing results for: " + esc(place.display_name) + "</p>"
        });
      }, function (err) {
        console.error(err);
        button.disabled = false;
        setResult("<h2>Road details</h2><p class='notice'>The address search isn't responding right now. " +
                  "You can still tap a road on the map.</p>");
      });
  });

  // Shared by address search and "Use my location".
  function handlePoint(latlng, opts) {
    currentPoint = { latlng: latlng, source: opts.source, label: opts.label, accuracy: opts.accuracy };
    if (searchMarker) map.removeLayer(searchMarker);
    if (accuracyCircle) { map.removeLayer(accuracyCircle); accuracyCircle = null; }
    searchMarker = L.marker(latlng, { title: opts.label || "Your location" }).addTo(map);
    if (opts.accuracy) {
      accuracyCircle = L.circle(latlng, {
        radius: opts.accuracy, color: "#0b5cad", weight: 1, fillOpacity: 0.1, interactive: false
      }).addTo(map);
    }
    map.setView(latlng, 17);

    var area = areas.find(function (a) { return inGeoJSON([latlng.lng, latlng.lat], a.boundary); });
    if (!area) {
      setResult("<h2>Road details</h2>" + opts.intro +
        "<p>That " + opts.what + " is outside the area this site covers so far (" +
        esc(document.getElementById("coverage-list").textContent) +
        "). More councils are coming.</p>");
      return;
    }
    var hit = nearestRoad(latlng, area);
    if (!hit) {
      setResult("<h2>Road details</h2>" + opts.intro +
        "<p>We couldn't find a road close to that point. Tap the road on the map instead.</p>");
      return;
    }
    selectRoad(hit.layer, opts.intro +
      "<p class='small'>Nearest road to that " + opts.what + ". If it's not the road you meant, tap the right one on the map.</p>");
    resultEl.focus();
  }

  // ---------------------------------------------------------------- use my location
  // The browser asks permission first. The location stays on the device: it's
  // only used here to find the nearest road (and in a report, if the person sends one).
  var locateBtn = document.getElementById("locate-btn");
  if (!("geolocation" in navigator)) {
    locateBtn.hidden = true;
  } else {
    locateBtn.addEventListener("click", function () {
      var label = locateBtn.textContent;
      locateBtn.disabled = true;
      locateBtn.textContent = "Finding you…";
      setResult("<h2>Road details</h2><p>Finding your location…</p>");

      function done() { locateBtn.disabled = false; locateBtn.textContent = label; }

      navigator.geolocation.getCurrentPosition(function (pos) {
        done();
        var acc = pos.coords.accuracy;
        var intro = "<p class='small'>Showing results for your current location (accurate to about " +
          Math.round(acc) + " m).</p>";
        if (acc > 100) {
          intro += "<p class='notice'>Your location is only approximate, so the road below may not be the right one. " +
            "Check the map, or tap the road you mean.</p>";
        }
        handlePoint(L.latLng(pos.coords.latitude, pos.coords.longitude),
          { source: "gps", accuracy: acc, what: "location", intro: intro });
      }, function (err) {
        done();
        var msg = {
          1: "Location access was blocked. You can allow it in your browser or phone settings, " +
             "or search for an address instead.",
          2: "Your device couldn't work out where you are. Try again outside, or search for an address instead.",
          3: "Finding your location took too long. Please try again, or search for an address instead."
        }[err.code] || "Something went wrong finding your location. Please search for an address instead.";
        setResult("<h2>Road details</h2><p class='notice'>" + msg + "</p>");
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    });
  }
})();
