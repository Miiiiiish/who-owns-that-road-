/*
  Who Owns That Road? — browser code.

  What happens:
  1. Load data/areas.json (which councils are built) and data/contacts.json.
  2. Draw each council's boundary. A council's roads, coloured by manager,
     load when the map is zoomed in on it (or a search lands in it).
  3. Tapping a road, searching an address, or "Use my location" fills in the
     "Road details" panel, including a problem report with quick-pick
     problems and an optional photo.
  4. A selected road has its own link (the #road=... part of the address), so
     it can be shared. Opening that link shows the same road.

  Street suggestions as you type come from our own data (data/streets/).
  Full addresses use Nominatim (OpenStreetMap). Its usage policy asks for no
  more than one request per second and no search-as-you-type, so Nominatim is
  only asked when the form is submitted or a house number is given.
*/
(function () {
  "use strict";

  var COLOURS = { state: "#1f4e9c", council: "#e07b00", park: "#2e7d32", unknown: "#7a7a7a" };
  var WEIGHTS = { state: 5, council: 3, park: 3, unknown: 2 };
  var NEAREST_ROAD_MAX_M = 200;
  var NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
  // Rough box around Victoria (west, north, east, south) so searches stay in Victoria.
  var VIC_VIEWBOX = "140.9,-33.9,150.1,-39.3";

  // Tip page address, e.g. "https://ko-fi.com/yourname". While this is empty, the
  // coffee links stay hidden everywhere. Set it back to "" to turn them off.
  var COFFEE_URL = "https://ko-fi.com/dexgreen";

  // Visitor counter (GoatCounter, no cookies). This is the "yourcode" part of
  // https://yourcode.goatcounter.com. While it's empty nothing is counted or sent.
  // Set it back to "" to turn the counter off.
  var GOATCOUNTER_CODE = "whoownsthatroad";
  // Only count the real site, not previews or copies.
  var LIVE_HOSTS = ["whoownsthatroad.com.au", "www.whoownsthatroad.com.au"];

  var areas = [];      // [{ slug, boundary (GeoJSON), bounds, roadsLayer (null until loaded) }]
  var contacts = null;
  var selectedLayer = null;
  var searchMarker = null;
  var accuracyCircle = null;
  // The point the person is asking about, used in the problem report:
  // { latlng, source: "map" | "search" | "gps", label, accuracy }
  var currentPoint = null;

  var resultEl = document.getElementById("result");
  var START_HTML = resultEl.innerHTML;   // the "Search for an address or tap a road" message
  var paneCloseBtn = document.getElementById("pane-close");

  // Full-screen map with floating panels. Must match the media query in css/style.css.
  var wideScreen = window.matchMedia("screen and (min-width: 900px) and (min-height: 560px)");

  // ---------------------------------------------------------------- map
  var map = L.map("map", { preferCanvas: true }).setView([-37.65, 145.2], 11);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  // The floating panels cover part of the map on wide screens. This is the uncovered strip
  // that matters, in pixels from the map's left edge, or null when nothing covers the map.
  function clearStrip() {
    if (!wideScreen.matches) return null;
    return {
      left: document.querySelector(".side").getBoundingClientRect().right,
      right: document.getElementById("pane").getBoundingClientRect().left
    };
  }
  var KEY_OPEN_MIN_HEIGHT = 800;   // window height in pixels
  var EDGE_GAP = 80;   // keep a chosen point at least this far from a panel

  // Put a point in the middle of the map, or on wide screens in the middle of the part
  // to the left of the road details.
  function centreOn(latlng, zoom) {
    var strip = clearStrip();
    if (strip) {
      var x = Math.min(Math.max(strip.right / 2, strip.left + EDGE_GAP), strip.right - EDGE_GAP);
      latlng = map.unproject(map.project(latlng, zoom).add([map.getSize().x / 2 - x, 0]), zoom);
    }
    map.setView(latlng, zoom);
  }

  // The road details grow when a road is tapped. If they would cover the tapped spot, slide the map left.
  function keepInView(latlng) {
    var strip = clearStrip();
    if (!strip) return;
    var over = map.latLngToContainerPoint(latlng).x - (strip.right - EDGE_GAP);
    if (over > 0) map.panBy([over, 0]);
  }

  // Canvas renderer with a generous tap tolerance, so thin lines are easy to hit on a phone.
  var renderer = L.canvas({ tolerance: 10 });

  // "unknown" roads that are probably the council's (the reasons come from scripts/03_build.py).
  var PROBABLY_COUNCIL = { lane: true, likely: true };

  function styleFor(feature) {
    var m = feature.properties.manager;
    if (PROBABLY_COUNCIL[feature.properties.why]) {   // dashed orange
      return { color: COLOURS.council, weight: 2, opacity: 0.9, dashArray: "4 4" };
    }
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

  // Rough council outlines load straight away (one small file). Each council's roads
  // load only once the map is zoomed in on that council (or a search or
  // location lands in it), so the page stays quick on phones even though the
  // rural councils have tens of thousands of tracks.
  var ROADS_MIN_ZOOM = 12;

  Promise.all([getJSON("data/areas.json"), getJSON("data/contacts.json")])
    .then(function (res) {
      var meta = res[0];
      contacts = res[1];
      showDataDate(meta);
      if (meta.streets_dir) streetsDir = meta.streets_dir;
      return getJSON(meta.outlines_file).then(function (outlines) {
        var bySlug = {};
        outlines.features.forEach(function (f) { bySlug[f.properties.slug] = f; });
        meta.areas.forEach(function (a) { addArea(a, bySlug[a.slug]); });
      });
    })
    .then(function () {
      document.getElementById("coverage-count").textContent = areas.length;
      document.getElementById("coverage-list").textContent =
        areas.map(function (a) { return councilName(a.slug); }).join(", ") + ".";
      var b = L.latLngBounds([]);
      areas.forEach(function (a) { b.extend(a.bounds); });
      // No animation, so the zoom check below sees the final zoom level.
      if (b.isValid()) {
        var strip = clearStrip();
        map.fitBounds(b, {
          animate: false,
          paddingTopLeft: [strip ? strip.left : 0, 0],
          paddingBottomRight: [strip ? map.getSize().x - strip.right : 0, 0]
        });
      }
      map.on("moveend", loadVisibleRoads);
      loadVisibleRoads();
      openRoadLink();
      window.addEventListener("hashchange", openRoadLink);
    })
    .catch(function (err) {
      console.error(err);
      setResult("<h2>Road details</h2><p class='notice'>Sorry, the map data didn't load. " +
                "Please try again later.</p>");
    });

  // Faint green park, reserve and state forest areas (not tappable: tapping selects
  // roads). They go in their own layer below the roads, and load with each council's roads.
  map.createPane("parks").style.zIndex = 350;   // roads and outlines are at 400
  var parksRenderer = L.canvas({ pane: "parks" });
  function addParks(gj) {
    L.geoJSON(gj, {
      renderer: parksRenderer, pane: "parks",
      style: { color: "#2e7d32", weight: 1, opacity: 0.4, fillColor: "#4caf50", fillOpacity: 0.12 },
      interactive: false
    }).addTo(map);
  }

  function drawOutline(gj) {
    return L.geoJSON(gj, {
      style: { color: "#6a3d9a", weight: 3, opacity: 0.5, fill: false },
      interactive: false
    }).addTo(map);
  }

  // Start with the rough outline. The detailed one replaces it when the
  // council's roads load.
  function addArea(area, outline) {
    var layer = drawOutline(outline);
    areas.push({
      slug: area.slug, boundary: outline, boundaryLayer: layer, bounds: layer.getBounds(),
      boundaryFile: area.boundary_file, roadsFile: area.roads_file, parksFile: area.parks_file,
      roadsLayer: null, roadsPromise: null
    });
  }

  // Load one council's roads and park outlines (once). Returns a promise for the area.
  // Park outlines are only decoration: if they fail to load, the roads still work.
  function ensureRoads(area) {
    if (!area.roadsPromise) {
      if (area.parksFile) {
        getJSON(area.parksFile).then(addParks, function (err) { console.error(err); });
      }
      area.roadsPromise = Promise.all([getJSON(area.roadsFile), getJSON(area.boundaryFile)]).then(function (res) {
        var roads = res[0];
        map.removeLayer(area.boundaryLayer);
        area.boundary = res[1];
        area.boundaryLayer = drawOutline(res[1]);
        area.roadsLayer = L.geoJSON(roads, {
          renderer: renderer,
          style: styleFor,
          onEachFeature: function (feature, layer) {
            feature.properties._area = area.slug;
            layer.on("click", function (e) {
              currentPoint = { latlng: e.latlng, source: "map" };
              selectRoad(layer);
              keepInView(e.latlng);
              // On a phone the answer is below the map, often off the screen. Scroll only as
              // far as needed to show the name and manager, so the map stays in view.
              if (!isSideBySide()) resultEl.querySelector(".manager").scrollIntoView({ block: "nearest" });
            });
          }
        }).addTo(map);
        return area;
      }, function (err) {
        area.roadsPromise = null;   // let a later attempt try again
        throw err;
      });
      updateZoomHint();
      area.roadsPromise.then(updateZoomHint, updateZoomHint);
    }
    return area.roadsPromise;
  }

  function loadVisibleRoads() {
    updateZoomHint();
    if (map.getZoom() < ROADS_MIN_ZOOM) return;
    var view = map.getBounds();
    areas.forEach(function (a) {
      if (view.intersects(a.bounds) && outlineTouches(a, view)) ensureRoads(a).catch(function (err) { console.error(err); });
    });
  }

  // Call fn(ring) for every ring of a council's outline ([[lng, lat], ...]).
  function eachRing(gj, fn) {
    (gj.features || [gj]).forEach(function (f) {
      var c = f.geometry.coordinates;
      (f.geometry.type === "Polygon" ? [c] : c).forEach(function (poly) { poly.forEach(fn); });
    });
  }

  // Is any part of the council really inside this box? Rural councils are big and
  // oddly shaped, so checking only their bounding box would load files nobody sees.
  function outlineTouches(area, box) {
    var c = box.getCenter();
    if (inGeoJSON([c.lng, c.lat], area.boundary)) return true;
    var b = L.bounds([box.getWest(), box.getSouth()], [box.getEast(), box.getNorth()]);
    var hit = false;
    eachRing(area.boundary, function (ring) {
      for (var i = 1; i < ring.length && !hit; i++) {
        // clipSegment gives false when the line misses the box completely.
        hit = !!L.LineUtil.clipSegment(L.point(ring[i - 1]), L.point(ring[i]), b, false);
      }
    });
    return hit;
  }

  // Small note on the map: "Zoom in to see roads" / "Loading roads…".
  var zoomHint = L.control({ position: "bottomleft" });
  zoomHint.onAdd = function () {
    var div = L.DomUtil.create("div", "zoom-hint");
    div.setAttribute("aria-live", "polite");
    return div;
  };
  zoomHint.addTo(map);
  function updateZoomHint() {
    var div = zoomHint.getContainer();
    var loading = areas.some(function (a) { return a.roadsPromise && !a.roadsLayer; });
    var text = loading ? "Loading roads…"
      : map.getZoom() < ROADS_MIN_ZOOM ? "Zoom in to see roads, or search an address" : "";
    div.textContent = text;
    div.hidden = !text;
  }

  // On wide screens the search panel covers the map's top left corner, so the zoom buttons
  // move to the bottom right and the note to the top (style.css keeps both clear of the panels).
  function placeControls() {
    map.zoomControl.setPosition(wideScreen.matches ? "bottomright" : "topleft");
    zoomHint.setPosition(wideScreen.matches ? "topleft" : "bottomleft");
  }
  placeControls();
  // addListener: older Safari doesn't have addEventListener here.
  if (wideScreen.addEventListener) wideScreen.addEventListener("change", placeControls);
  else wideScreen.addListener(placeControls);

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
    resultEl.scrollTop = 0;
    paneCloseBtn.hidden = true;   // selectRoad shows it again
    closeAbout();                 // the answer goes where "About" was
  }

  // ---------------------------------------------------------------- floating panels (wide screens)
  // "About" holds the sharing buttons, disclaimer, sources and privacy notes. On phones it's
  // simply the bottom of the page, always showing, and these functions make no difference.
  var aboutEl = document.getElementById("about");
  var aboutBtn = document.getElementById("about-open");
  var aboutOpener = null;   // what to go back to when it closes

  function openAbout(opener) {
    aboutOpener = opener;
    document.body.classList.add("about-showing");
    aboutBtn.setAttribute("aria-expanded", "true");
    aboutEl.scrollTop = 0;
  }
  function closeAbout() {
    document.body.classList.remove("about-showing");
    aboutBtn.setAttribute("aria-expanded", "false");
  }
  function closeAboutAndReturn() {
    closeAbout();
    if (aboutOpener) aboutOpener.focus();
  }
  aboutBtn.addEventListener("click", function () {
    if (document.body.classList.contains("about-showing")) { closeAbout(); return; }
    openAbout(aboutBtn);
    aboutEl.focus();
  });
  document.getElementById("about-close").addEventListener("click", closeAboutAndReturn);
  aboutEl.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && wideScreen.matches) closeAboutAndReturn();
  });

  // Closing the road details also unselects the road and removes its link and marker.
  paneCloseBtn.addEventListener("click", function () {
    if (selectedLayer) selectedLayer.setStyle(styleFor(selectedLayer.feature));
    selectedLayer = null;
    currentPoint = null;
    if (searchMarker) { map.removeLayer(searchMarker); searchMarker = null; }
    if (accuracyCircle) { map.removeLayer(accuracyCircle); accuracyCircle = null; }
    setRoadHash("");
    setResult(START_HTML);
    input.focus();
  });

  // Start with the map key folded away where it would run into the search panel.
  if (wideScreen.matches && window.innerHeight < KEY_OPEN_MIN_HEIGHT) {
    document.getElementById("legend-details").open = false;
  }

  function coffeeLink() {
    return "<a href='" + esc(COFFEE_URL) + "' target='_blank' rel='noopener'><span class='coffee-icon' aria-hidden='true'>☕</span> Buy me a coffee</a>";
  }

  // A finished road answer, with the coffee link at the very end so it never gets
  // between someone and the contact details. Loading and error messages use setResult.
  function setRoadResult(html) {
    setResult(html + (COFFEE_URL
      ? "<p class='coffee'>Did this help? This site is free to use. " + coffeeLink() + " to help keep it running.</p>"
      : ""));
  }

  if (COFFEE_URL) {
    var coffeeFooter = document.getElementById("coffee-footer");
    coffeeFooter.innerHTML = "This site is free to use. " + coffeeLink() + " to help keep it running.";
    coffeeFooter.hidden = false;
  }

  // ---------------------------------------------------------------- visitor counter
  // Counts one visit when the page opens. Searches, roads and locations are never sent:
  // the page name is fixed as "/", and nothing else in this file talks to the counter.
  if (GOATCOUNTER_CODE) {
    document.getElementById("counter-note").hidden = false;
    if (LIVE_HOSTS.indexOf(location.hostname) !== -1) {
      window.goatcounter = { path: "/", no_events: true };
      var counter = document.createElement("script");
      counter.async = true;
      counter.src = "vendor/goatcounter/count.js";
      counter.setAttribute("data-goatcounter", "https://" + GOATCOUNTER_CODE + ".goatcounter.com/count");
      document.body.appendChild(counter);
    }
  }

  // "WARRANDYTE STATE PARK" or "Warrandyte State Park" -> "Warrandyte State Park"
  function titleCase(s) {
    if (s !== s.toUpperCase()) return s;
    return s.toLowerCase().replace(/\b([a-z])/g, function (m) { return m.toUpperCase(); });
  }

  function councilName(slug) {
    var c = contacts && contacts.councils[slug];
    if (c) return c.name;
    // No contact entry yet (e.g. a neighbouring council): "yarra_ranges" -> "Yarra Ranges council"
    return slug.split("_").map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); })
      .join(" ") + " council";
  }

  // A council's contact entry, or a stand-in when we haven't added one yet
  // (e.g. a council built with --all before its contacts were added).
  function councilContact(slug) {
    return (contacts && contacts.councils[slug]) ||
      { name: councilName(slug), phone: null, email: null, web: null, missing: true };
  }

  function contactHtml(c) {
    if (c && c.missing) {
      return "<p class='notice'>We haven't added contact details for " + esc(c.name) + " yet. " +
        "Search for the council's website to find its phone number and online request form.</p>";
    }
    if (!c) {
      return "<p class='notice'>We don't have contact details for this authority yet.</p>";
    }
    var rows = "";
    if (c.phone) {
      rows += "<dt>Phone</dt><dd><a href='tel:" + esc(c.phone.replace(/\s/g, "")) + "'>" +
        esc(c.phone) + "</a>" + (c.phone_note ? " (" + esc(c.phone_note) + ")" : "") + "</dd>";
    }
    if (c.after_hours_phone && c.after_hours_phone === c.phone) {
      var note = c.after_hours_note || "same number";
      rows += "<dt>Urgent, after hours</dt><dd>" + esc(note.charAt(0).toUpperCase() + note.slice(1)) + "</dd>";
    } else if (c.after_hours_phone) {
      rows += "<dt>Urgent, after hours</dt><dd><a href='tel:" + esc(c.after_hours_phone.replace(/\s/g, "")) + "'>" +
        esc(c.after_hours_phone) + "</a>" + (c.after_hours_note ? " (" + esc(c.after_hours_note) + ")" : "") + "</dd>";
    }
    if (c.email) {
      rows += "<dt>Email</dt><dd><a href='mailto:" + esc(c.email) + "'>" + esc(c.email) + "</a></dd>";
    }
    if (c.web) {
      rows += "<dt>Online</dt><dd><a href='" + esc(c.web) + "' target='_blank' rel='noopener'>" +
        esc(c.web_label || c.web) + "</a></dd>";
    }
    var isCouncil = Object.keys(contacts.councils).some(function (k) { return contacts.councils[k] === c; });
    return "<dl>" + rows + "</dl><p class='small'>Contact details collected from " +
      (isCouncil ? "council websites and Local Government Victoria" : "the authority's website") +
      ", " + esc(contacts.collected) + ".</p>";
  }

  // Park manager names from the PARKRES data, in plain words.
  var PARK_MANAGER_NAMES = {
    "Parks Victoria as COM": "Parks Victoria",
    "Parks Victoria MSA Schedule 4 Third Party Land": "Parks Victoria",
    "Melbourne Water Corporation": "Melbourne Water",
    "Committee of Management": "a committee of management",
    "DEECA": "the Department of Energy, Environment and Climate Action (DEECA)",
    "DEECA state forest": "the Department of Energy, Environment and Climate Action (DEECA)",
    "Water Authority (Not MWC)": "a water authority",
    "Other Government Authority": "another government authority"
  };

  // Why a road is shown as "unknown" (set by scripts/03_build.py).
  var UNKNOWN_TEXT = {
    no_code: {
      title: "not on the public road lists we use",
      body: "This is often a track in a park or forest, a private road or driveway, or a new street that " +
        "hasn't been added to the official lists yet. It may be managed by Parks Victoria, Melbourne Water, " +
        "a private owner or the council."
    },
    track: {
      title: "probably not the council (track or minor road)",
      body: "Government map data lists this as a track or minor unsealed or unnamed road. Roads like this are " +
        "usually in parks, reserves, state forests or private land, and are often managed by Parks Victoria, " +
        "DEECA, Melbourne Water or a private owner rather than the council."
    },
    likely: {
      title: "probably the council, check with them",
      body: "This is a named, unsealed road. Roads like this are often looked after by the council, but the " +
        "public map data doesn't say who manages this one, so this is our best guess. Some are private roads, " +
        "or are managed by Parks Victoria, DEECA or a water authority."
    },
    lane: {
      title: "probably the council (lane or minor road)",
      body: "Government map data lists this as an unnamed lane or minor road. In built-up areas many lanes are " +
        "managed by the council, but some are private rights of way or driveways."
    },
    freeway: {
      title: "probably the Victorian Government (freeway)",
      body: "This is a freeway, ramp or tollway section that isn't on the state's list of managed roads. " +
        "It may be a new section, or a toll road run by a private operator. The Department of Transport " +
        "and Planning can tell you who manages it."
    },
    other_org: {
      title: "another organisation (not the council)",
      body: "Government map data lists an organisation other than the council as responsible for this road, " +
        "for example the managers of a cemetery or reserve."
    }
  };

  function showRoad(props, intro) {
    var head = "<h2>Road details</h2>" + (intro || "") +
      "<p class='road-name'>" + esc(props.name) + "</p>";

    if (props.manager === "park") {
      var pm = props.park_key && contacts.land_managers ? contacts.land_managers[props.park_key] : null;
      var mgr = PARK_MANAGER_NAMES[props.park_mgr] || props.park_mgr;   // e.g. "a committee of management"
      var pmName = pm ? pm.name : mgr.charAt(0).toUpperCase() + mgr.slice(1);
      var parkNote = props.check === "park_street"
        ? "<p class='notice'>This looks like an ordinary street, so it may be managed by the council rather than " +
          "the park. If in doubt, contact " + esc(councilName(props._area)) + " and they can redirect you.</p>"
        : "";
      setRoadResult(head +
        "<p class='manager park'>Managed by: " + esc(pmName) + "</p>" +
        "<p>This road is inside <strong>" + esc(titleCase(props.park)) + "</strong>, which is managed by " +
        esc(mgr) + ". " + (props.park_mgr === "Committee of Management"
          ? "Committees of management are often run by the council or a community group."
          : props.park_mgr === "DEECA state forest"
          ? "Roads and tracks in state forests are usually looked after by DEECA, not the council. " +
            "Some are closed in winter: check closures before you travel."
          : "Roads and tracks inside parks are usually looked after by the park manager, not the council.") +
        "</p>" + parkNote +
        "<h3>Who to contact</h3>" +
        (pm ? contactHtml(pm) + reportHtml(pm)
            : "<p>We don't have contact details for the manager. Start with " +
              esc(councilName(props._area)) + ", who can tell you who manages it.</p>" +
              contactHtml(councilContact(props._area)) + reportHtml(councilContact(props._area))));
      wireReport(props, pm || councilContact(props._area), !pm || props.check === "park_street");
      return;
    }

    if (props.manager === "unknown" && props.why === "freeway") {
      setRoadResult(head +
        "<p class='manager unknown'>Managed by: " + esc(UNKNOWN_TEXT.freeway.title) + "</p>" +
        "<p>" + esc(UNKNOWN_TEXT.freeway.body) + "</p>" +
        "<h3>Who to contact</h3>" + contactHtml(contacts.state) + reportHtml(contacts.state));
      wireReport(props, contacts.state, true);
      return;
    }

    if (props.manager === "unknown") {
      setRoadResult(head +
        "<p class='manager " + (PROBABLY_COUNCIL[props.why] ? "likely" : "unknown") + "'>Managed by: " +
        esc(UNKNOWN_TEXT[props.why] ? UNKNOWN_TEXT[props.why].title
          : "not on the public road lists we use") + "</p>" +
        "<p>" + esc(UNKNOWN_TEXT[props.why] ? UNKNOWN_TEXT[props.why].body : UNKNOWN_TEXT.no_code.body) + "</p>" +
        "<h3>Who to contact</h3><p>Start with " + esc(councilName(props._area)) +
        ". If it isn't theirs, they can usually tell you who manages it.</p>" +
        contactHtml(councilContact(props._area)) +
        reportHtml(councilContact(props._area)));
      wireReport(props, councilContact(props._area), true);
      return;
    }

    var isState = props.manager === "state";
    var councilSlug = props.other_council || props._area;  // boundary roads can belong to the neighbour
    var who = isState ? contacts.state : councilContact(councilSlug);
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
    setRoadResult(head +
      "<p class='manager " + (isState ? "state" : "council") + "'>Managed by: " + esc(whoName) + "</p>" +
      unsure +
      "<h3>Who to contact</h3>" + contactHtml(who) +
      reportHtml(who)
    );
    wireReport(props, who, !!(props.other_council || props.check));
  }

  // ---------------------------------------------------------------- problem report
  // Nothing is sent or uploaded by this site. Depending on the device:
  //  - no photo:            "Email" opens the person's own email app, all filled in
  //  - photo + phone:       "Send report with photo" opens the phone's Share menu with
  //                         the photo and text (email links can't carry attachments,
  //                         and the Share menu can't fill in the recipient, so we
  //                         offer a "Copy email address" button alongside)
  //  - photo + computer:    "Email" opens as usual; they attach the photo themselves
  //  - state roads:         no email address, so copy/share and use DTP's online form

  // Quick-pick problems. urgent: show "phone now if it's dangerous".
  // signals: traffic lights are run by the state, whoever manages the road.
  var PROBLEMS = [
    { label: "Pothole" },
    { label: "Rubbish or dumped items" },
    { label: "Fallen tree or branch", urgent: true },
    { label: "Damaged or missing sign" },
    { label: "Faded line markings" },
    { label: "Flooding or blocked drain", urgent: true },
    { label: "Damaged footpath or kerb" },
    { label: "Overgrown trees or grass" },
    { label: "Dead animal" },
    { label: "Traffic lights not working", urgent: true, signals: true }
  ];

  // Kept between road selections, so tapping a different road doesn't lose
  // the photo or the ticked problems.
  var report = { picked: [], photo: null, photoUrl: null };

  // Phones and tablets (a finger rather than a mouse) get separate camera and library buttons.
  var IS_TOUCH = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;

  var canShareFiles = (function () {
    try {
      var f = new File(["x"], "x.jpg", { type: "image/jpeg" });
      return !!(navigator.canShare && navigator.canShare({ files: [f] }));
    } catch (e) { return false; }
  })();

  function reportHtml(who) {
    if (!who) return "";
    var chips = PROBLEMS.map(function (p, i) {
      var on = report.picked.indexOf(p.label) !== -1;
      return "<button type='button' class='chip' data-i='" + i + "' aria-pressed='" + on + "'>" +
        esc(p.label) + "</button>";
    }).join("");
    return "<h3>Report a problem</h3>" +
      "<fieldset class='chips'><legend>What's the problem? Tap any that apply.</legend>" + chips + "</fieldset>" +
      "<div id='urgent-note' aria-live='polite'></div>" +
      "<label for='problem' class='field-label'>Anything else? (optional)</label>" +
      "<textarea id='problem' rows='2' placeholder='e.g. about 30 cm wide, in the left lane near the bus stop'></textarea>" +
      "<div class='photo-row'>" +
        // Two hidden file inputs. "capture" opens the camera straight away; without it
        // newer Android phones only offer the photo library, so phones get both.
        "<input type='file' id='photo-camera' accept='image/*' capture='environment' class='visually-hidden' tabindex='-1'>" +
        "<input type='file' id='photo-library' accept='image/*' class='visually-hidden' tabindex='-1'>" +
        "<div class='photo-buttons'>" +
          (IS_TOUCH ? "<button type='button' id='photo-take' class='button secondary'>Take a photo</button>" : "") +
          "<button type='button' id='photo-pick' class='button secondary'>" +
            (IS_TOUCH ? "Choose from library" : "Add a photo") + "</button>" +
        "</div>" +
        "<div id='photo-preview'></div>" +
      "</div>" +
      "<div class='report-actions'>" +
        "<button type='button' id='share-report' class='button' hidden></button>" +
        (who.email ? "<a id='email-report' class='button' href='#'>Email " + esc(who.name) + "</a>" : "") +
        "<button type='button' id='copy-address' class='button secondary' hidden>Copy email address</button>" +
        "<button type='button' id='copy-report' class='button secondary'>Copy report details</button>" +
      "</div>" +
      "<p id='copy-status' class='small' aria-live='polite'></p>" +
      "<p id='report-help' class='small'></p>";
  }

  function reportPoint() {
    if (currentPoint) return currentPoint;
    return { latlng: selectedLayer.getCenter(), source: "map" };  // fallback: middle of the road
  }

  function buildReport(props, unsure) {
    var pt = reportPoint();
    var lat = pt.latlng.lat.toFixed(5), lng = pt.latlng.lng.toFixed(5);
    var where = props.name + (props.suburb ? ", " + props.suburb : "");
    var extra = ((document.getElementById("problem") || {}).value || "").trim();
    var problem = report.picked.join(", ");
    if (extra) problem = problem ? problem + ". " + extra : extra;
    var source = {
      map: "point I selected on a map",
      search: "searched address: " + (pt.label || ""),
      link: "middle of this section of road, not the exact spot",
      gps: "my phone's location" + (pt.accuracy ? ", accurate to about " + Math.round(pt.accuracy) + " m" : "")
    }[pt.source];
    var lines = [
      "Hello,",
      "",
      "I'd like to report a problem on " + where + ".",
      "",
      "Problem: " + (problem || "[please describe, e.g. pothole, damaged sign, fallen tree]"),
      "",
      "Location: " + lat + ", " + lng + " (" + source + ")",
      "Map: https://www.google.com/maps/search/?api=1&query=" + lat + "," + lng
    ];
    if (report.photo) lines.push("Photo: attached");
    lines.push("", "Nearest address or landmark: ", "My name and phone (optional): ", "");
    if (unsure) {
      lines.push("I wasn't completely sure who manages this road, so please pass this on if it isn't yours.", "");
    }
    lines.push("Thanks.", "", "(Road found using Who Owns That Road?, " + location.origin + location.pathname + ")");
    var subject = (report.picked.length ? report.picked[0] + " on " : "Road problem: ") + where;
    return { subject: subject, body: lines.join("\n") };
  }

  function wireReport(props, who, unsure) {
    if (!who || !document.getElementById("copy-report")) return;
    var isState = who === contacts.state;
    var el = function (id) { return document.getElementById(id); };
    var status = el("copy-status");

    // Quick-pick buttons
    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (btn) {
      btn.addEventListener("click", function () {
        var label = PROBLEMS[+btn.dataset.i].label;
        var at = report.picked.indexOf(label);
        if (at === -1) report.picked.push(label); else report.picked.splice(at, 1);
        btn.setAttribute("aria-pressed", at === -1);
        refresh();
      });
    });
    el("problem").addEventListener("input", refresh);

    // Photo
    if (el("photo-take")) el("photo-take").addEventListener("click", function () { el("photo-camera").click(); });
    el("photo-pick").addEventListener("click", function () { el("photo-library").click(); });
    function onPhoto() {
      var file = this.files && this.files[0];
      this.value = "";  // so choosing the same photo again still fires
      if (!file) return;
      status.textContent = "Preparing photo…";
      shrinkPhoto(file).then(function (small) {
        if (report.photoUrl) URL.revokeObjectURL(report.photoUrl);
        report.photo = small;
        report.photoUrl = URL.createObjectURL(small);
        status.textContent = "";
        refresh();
      });
    }
    el("photo-camera").addEventListener("change", onPhoto);
    el("photo-library").addEventListener("change", onPhoto);

    // Send / copy
    el("share-report").addEventListener("click", function () {
      var r = buildReport(props, unsure);
      navigator.share({ files: [report.photo], title: r.subject, text: r.subject + "\n\n" + r.body })
        .then(function () { status.textContent = "Shared. Check it sent from your email app."; },
              function (err) { if (err.name !== "AbortError") status.textContent = "Couldn't open the Share menu. Try Copy report details instead."; });
    });
    el("copy-address").addEventListener("click", function () {
      copyText(who.email).then(function () { status.textContent = "Email address copied: " + who.email; },
        function () { status.textContent = "Email address: " + who.email; });
    });
    el("copy-report").addEventListener("click", function () {
      var r = buildReport(props, unsure);
      var text = r.subject + "\n\n" + r.body;
      copyText(text).then(function () {
        status.textContent = "Copied. Paste it into the email or online form.";
      }, function () {
        status.textContent = "Couldn't copy automatically. Please select and copy the text below.";
        var ta = document.createElement("textarea");
        ta.value = text; ta.rows = 10; ta.readOnly = true;
        status.after(ta); ta.select();
      });
    });

    function refresh() {
      var r = buildReport(props, unsure);
      var hasPhoto = !!report.photo;
      var sharing = hasPhoto && canShareFiles;

      // Urgent note
      var picked = PROBLEMS.filter(function (p) { return report.picked.indexOf(p.label) !== -1; });
      var note = "";
      if (picked.some(function (p) { return p.signals; })) {
        note += "<p class='notice'>Traffic lights are managed by the Department of Transport and Planning, " +
          "whoever manages the road. Phone <a href='tel:131170'>13 11 70</a> (24 hours).</p>";
      } else if (picked.some(function (p) { return p.urgent; })) {
        var tel = function (n) { return "<a href='tel:" + esc(n.replace(/\s/g, "")) + "'>" + esc(n) + "</a>"; };
        var phones;
        if (!who.phone) {
          phones = esc(who.name);
        } else if (isState) {
          phones = tel(who.phone) + " (24 hours)";
        } else if (who.after_hours_phone && who.after_hours_phone !== who.phone) {
          phones = tel(who.phone) + " (business hours) or " + tel(who.after_hours_phone) + " (after hours)";
        } else {
          phones = tel(who.phone) + (who.after_hours_phone ? " (day or night)" : "");
        }
        note += "<p class='notice'>If it's blocking the road or dangerous right now, please phone instead: " +
          phones + ". In an emergency, call 000.</p>";
      }
      el("urgent-note").innerHTML = note;

      // Photo preview
      if (el("photo-take")) el("photo-take").textContent = hasPhoto ? "Take a new photo" : "Take a photo";
      el("photo-pick").textContent = IS_TOUCH ? "Choose from library" : (hasPhoto ? "Change photo" : "Add a photo");
      el("photo-preview").innerHTML = hasPhoto
        ? "<img src='" + report.photoUrl + "' alt='Your photo of the problem'>" +
          "<button type='button' id='photo-remove' class='link-button'>Remove photo</button>"
        : "";
      if (hasPhoto) {
        el("photo-remove").addEventListener("click", function () {
          URL.revokeObjectURL(report.photoUrl);
          report.photo = report.photoUrl = null;
          refresh();
        });
      }

      // Which send buttons to show
      var share = el("share-report"), email = el("email-report");
      share.hidden = !sharing;
      share.textContent = who.email ? "Send report with photo" : "Share report and photo";
      if (email) {
        email.hidden = sharing;
        email.href = "mailto:" + who.email + "?subject=" + encodeURIComponent(r.subject) +
          "&body=" + encodeURIComponent(r.body);
      }
      el("copy-address").hidden = !(sharing && who.email);

      // Help text
      var help;
      if (sharing && who.email) {
        help = "Your phone will ask which app to use. Choose your email app, then put " +
          esc(who.email) + " in the To line (use Copy email address first).";
      } else if (who.missing) {
        help = "Copy the report details, then send them to " + esc(who.name) + " using the contact details " +
          "on its website.";
      } else if (!who.email) {
        help = "There's no email address for " + (isState || /^City of /.test(who.name) ? "the " : "") + esc(who.name) + ". Copy the details, then use their " +
          "<a href='" + esc(who.web) + "' target='_blank' rel='noopener'>" + (isState ? "online form" : "contact page") + "</a>" +
          (hasPhoto ? " and add your photo there if the form allows it" : "") +
          ". For urgent hazards, phone " + esc(who.phone) + (isState ? " (24 hours)" : "") + ".";
      } else if (hasPhoto) {
        help = "Your browser can't attach the photo for you. When your email opens, attach the photo before sending.";
      } else {
        help = "Opens your own email app with everything filled in. Nothing is sent until you press send.";
      }
      el("report-help").innerHTML = help;
    }
    refresh();
  }

  // Phone photos are often 3 to 12 MB. Shrink to 1600 px JPEG so the email sends
  // quickly. Re-drawing the photo also drops its hidden metadata (e.g. camera
  // GPS). If anything fails, use the original.
  function shrinkPhoto(file) {
    var MAX = 1600;
    if (!window.createImageBitmap) return Promise.resolve(file);
    return createImageBitmap(file).then(function (bmp) {
      var scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (resolve) {
        c.toBlob(function (blob) {
          resolve(blob ? new File([blob], "road-problem.jpg", { type: "image/jpeg" }) : file);
        }, "image/jpeg", 0.85);
      });
    }).catch(function () { return file; });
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
    addShare(layer);
    paneCloseBtn.hidden = false;
  }

  // ---------------------------------------------------------------- sharing a road
  // A road's link looks like https://whoownsthatroad.com.au/#road=-37.721574,145.137036
  //  - The point is the middle of that section of road, never the address searched or
  //    the phone's location, so sharing a link doesn't give away where someone lives.
  //    It's also well away from intersections, where the wrong road could be picked.
  //  - Browsers don't send the part after "#" to any server, so neither the web host
  //    nor the visitor counter sees which road it is.

  // The point halfway along a road, measured along the line (longest piece if it has several).
  function roadMiddle(layer) {
    var g = layer.feature.geometry;
    var best = null, bestLen = -1;
    (g.type === "LineString" ? [g.coordinates] : g.coordinates).forEach(function (line) {
      var pts = line.map(function (c) { return L.latLng(c[1], c[0]); });
      var len = 0;
      for (var i = 1; i < pts.length; i++) len += pts[i - 1].distanceTo(pts[i]);
      if (len > bestLen) { bestLen = len; best = pts; }
    });
    var left = bestLen / 2;
    for (var i = 1; i < best.length; i++) {
      var d = best[i - 1].distanceTo(best[i]);
      if (d > 0 && d >= left) {
        var t = left / d, a = best[i - 1], b = best[i];
        return L.latLng(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t);
      }
      left -= d;
    }
    return best[0];
  }

  function setRoadHash(hash) {
    // replaceState: doesn't add a Back button step for every road tapped.
    history.replaceState(null, "", location.pathname + location.search + hash);
  }

  // Put the road's link in the address bar, and a share button at the end of the result.
  function addShare(layer) {
    var props = layer.feature.properties;
    var mid = roadMiddle(layer);
    var hash = "#road=" + mid.lat.toFixed(6) + "," + mid.lng.toFixed(6);
    setRoadHash(hash);

    var managerEl = resultEl.querySelector(".manager");
    if (!managerEl) return;
    var url = location.origin + location.pathname + hash;
    var where = props.name + (props.suburb ? ", " + props.suburb : "");
    var text = where + ". " + managerEl.textContent + "." +
      (props.check ? " The official records aren't certain about this section, so check with them." : "");
    var full = text + "\nWho to contact: " + url;

    // One button at the bottom of the result, above the coffee line. Phones open the
    // Share menu; computers copy the answer and link.
    var box = document.createElement("div");
    box.className = "share";
    box.innerHTML = "<button type='button' class='button secondary' id='share-page'>Share this page</button>" +
      "<p id='share-status' class='small' aria-live='polite'></p>";
    resultEl.insertBefore(box, resultEl.querySelector(".coffee"));
    var status = box.querySelector("#share-status");

    function copyAnswer() {
      copyText(full).then(function () {
        status.textContent = "Copied the answer and link. Paste it into a message, comment or post.";
      }, function () {
        status.textContent = "Couldn't copy automatically. Please select and copy the text below.";
        if (box.querySelector("textarea")) return;
        var ta = document.createElement("textarea");
        ta.value = full; ta.rows = 4; ta.readOnly = true;
        ta.setAttribute("aria-label", "Answer and link to copy");
        box.appendChild(ta); ta.select();
      });
    }
    box.querySelector("#share-page").addEventListener("click", function () {
      if (!(IS_TOUCH && navigator.share)) { copyAnswer(); return; }
      navigator.share({ title: where, text: text, url: url }).catch(function (err) {
        if (err.name !== "AbortError") copyAnswer();
      });
    });
  }

  // "Share this site": always the home page, whatever road is selected.
  (function () {
    var SITE_URL = "https://whoownsthatroad.com.au/";
    var el = function (id) { return document.getElementById(id); };
    var status = el("site-share-status"), top = el("share-top"), share = el("site-share"), copy = el("site-copy");
    var canShare = IS_TOUCH && !!navigator.share;

    function openShareMenu() {
      navigator.share({
        title: "Who Owns That Road?",
        text: "Find out who manages a road in Victoria and who to contact about problems like potholes.",
        url: SITE_URL
      }).catch(function (err) {
        if (err.name === "AbortError") return;
        status.textContent = "Couldn't open the Share menu. Try one of the other buttons.";
        showSection();
      });
    }
    function showSection() {
      openAbout(top);
      el("share-site").scrollIntoView();
      el("share-site").focus({ preventScroll: true });
    }

    // The button at the top opens the phone's Share menu, or on a computer goes to the buttons below.
    top.hidden = false;
    top.addEventListener("click", canShare ? openShareMenu : showSection);
    share.hidden = !canShare;
    share.addEventListener("click", openShareMenu);
    copy.hidden = false;
    copy.addEventListener("click", function () {
      copyText(SITE_URL).then(function () { status.textContent = "Link copied."; },
        function () { status.textContent = "Couldn't copy automatically. The address is " + SITE_URL; });
    });
  })();

  // If the page was opened with a road link, show that road. "#search=main road eltham"
  // (used by the council pages) fills in the search box and lists the matching streets.
  function openRoadLink() {
    if (location.hash.indexOf("#search=") === 0) {
      try { input.value = decodeURIComponent(location.hash.slice(8)); } catch (e) { return; }
      input.focus();
      updateList();
      return;
    }
    var m = /^#road=(-?\d{1,2}(?:\.\d+)?),(\d{1,3}(?:\.\d+)?)$/.exec(location.hash.replace(/%2C/i, ","));
    if (!m || +m[1] < -90 || +m[2] > 180) return;
    handlePoint(L.latLng(+m[1], +m[2]), {
      source: "link", label: "Shared road", what: "road", exact: true,
      intro: "<p class='small'>Showing a shared road. To report a problem, tap the exact spot on the map first.</p>"
    });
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
    if (!area.roadsLayer) return null;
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
    // A suggestion is highlighted, or only one street matches: use it.
    var pick = activeIndex >= 0 ? shown[activeIndex] : (shown.length === 1 ? shown[0] : null);
    closeList();
    setRoadHash("");   // the last road's link no longer matches what's on screen
    if (pick) { chooseStreet(pick, parseQuery(q).num); return; }
    geocode(q, null);
  });

  // Look up a full address with Nominatim. If it finds nothing and we know the
  // street (picked from the list), fall back to the street itself.
  function geocode(q, street) {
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
          if (street) { goToStreet(street, "We couldn't find that house number, so this shows the street. "); return; }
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
        if (street) { goToStreet(street, "The address search isn't responding, so this shows the street. "); return; }
        setResult("<h2>Road details</h2><p class='notice'>The address search isn't responding right now. " +
                  "You can still tap a road on the map.</p>");
      });
  }

  // ---------------------------------------------------------------- street suggestions
  // As you type, suggest matching streets from our own road data (every named
  // road in the covered councils, with its suburb). This runs in the browser
  // and doesn't use Nominatim, so it's fine to search on every key press.
  var listEl = document.getElementById("street-list");
  var statusEl = document.getElementById("street-status");
  var MAX_SHOWN = 8;
  // Street lists are split by the street name's first two letters (data/streets/be.json
  // etc.), so only the part needed for what's typed is downloaded.
  var streetsDir = "data/streets/";
  var shardData = {};          // "be" -> [{ name, suburb, lon, lat, words }]
  var shardPromise = {};
  var shown = [];              // streets currently in the list
  var activeIndex = -1;

  // Common abbreviations people type, so "beaconsfield rd" finds "Beaconsfield Road".
  var ABBR = {
    rd: "road", st: "street", ave: "avenue", av: "avenue", dr: "drive", ct: "court", cres: "crescent",
    cr: "crescent", pde: "parade", hwy: "highway", ln: "lane", pl: "place", tce: "terrace", gr: "grove",
    gve: "grove", cl: "close", bvd: "boulevard", blvd: "boulevard", cct: "circuit", sq: "square",
    mt: "mount", fwy: "freeway", wy: "way", esp: "esplanade", tk: "track", trk: "track"
  };

  // Apostrophes are dropped, so "o'connor" finds Vicmap's "Oconnor Street".
  function words(text) {
    return text.toLowerCase().replace(/['\u2019]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  }

  // Must match shard_key() in scripts/03_build.py.
  function shardKey(token) {
    return /^[a-z]/.test(token) ? token.slice(0, 2) : "0";
  }

  // The lists to search for a first word: "mt" could be stored as "Mt" or "Mount".
  function shardKeys(token) {
    var keys = [shardKey(token)], full = ABBR[token] && shardKey(ABBR[token]);
    if (full && full !== keys[0]) keys.push(full);
    return keys;
  }

  function loadShard(key) {
    if (!shardPromise[key]) {
      shardPromise[key] = getJSON(streetsDir + key + ".json").then(function (d) {
        shardData[key] = d.streets.map(function (r) {
          return { name: r[0], suburb: r[1], lon: r[2], lat: r[3], words: words(r[0] + " " + r[1]) };
        });
      }, function (err) {
        if (!/ 404$/.test(err.message)) {
          console.error(err);
          delete shardPromise[key];   // try again on the next key press
          return "failed";
        }
        shardData[key] = [];          // no streets start with these letters
      }).then(function (outcome) {
        if (outcome === "failed") {
          showList([], "Street names didn't load. Press Search to look up the address instead.");
        } else if (document.activeElement === input && input.value.trim()) updateList();
      });
    }
    return shardPromise[key];
  }

  // Split "32 Beaconsfield Rd, Briar Hill" into a house number and search words.
  function parseQuery(q) {
    var m = q.match(/^\s*((?:unit\s+|u\s*|lot\s+)?\d+[a-z]?(?:\s*[\/-]\s*\d+[a-z]?)?)\s+(?=[a-z])/i);
    var num = m ? m[1].replace(/\s+/g, "") : "";
    return { num: num, tokens: words(m ? q.slice(m[0].length) : q) };
  }

  function matches(street, tokens) {
    return tokens.every(function (t) {
      var full = ABBR[t];
      return street.words.some(function (w) {
        return w.indexOf(t) === 0 || (full && w.indexOf(full) === 0);
      });
    });
  }

  function updateList() {
    var q = parseQuery(input.value);
    activeIndex = -1;
    input.removeAttribute("aria-activedescendant");
    if (q.tokens.join("").length < 3) { closeList(); return; }
    var first = q.tokens[0], firstFull = ABBR[first];
    var keys = shardKeys(first);
    if (!keys.every(function (k) { return shardData[k]; })) {
      keys.forEach(loadShard);
      showList([], "Loading street names…");
      return;
    }
    var streets = [].concat.apply([], keys.map(function (k) { return shardData[k]; }));
    var hits = [];
    for (var i = 0; i < streets.length && hits.length < 300; i++) {
      if (matches(streets[i], q.tokens)) hits.push(streets[i]);
    }
    // Best first: names starting with everything typed ("st helena" -> St Helena Road),
    // then names starting with the first word, then the rest. A to Z within each.
    var phrase = q.tokens.join(" ");
    var phraseFull = q.tokens.map(function (t) { return ABBR[t] || t; }).join(" ");
    function rank(s) {
      var n = s.name.toLowerCase().replace(/[^a-z0-9]+/g, " ");
      if (n.indexOf(phrase) === 0 || n.indexOf(phraseFull) === 0) return 0;
      return n.indexOf(first) === 0 || (firstFull && n.indexOf(firstFull) === 0) ? 1 : 2;
    }
    hits.sort(function (a, b) {
      return rank(a) - rank(b) || a.name.localeCompare(b.name) || a.suburb.localeCompare(b.suburb);
    });
    var note = !hits.length
      ? "No matching street in the area we cover. Press Search to look up the address instead."
      : hits.length > MAX_SHOWN ? "More streets match. Keep typing, or add the suburb." : "";
    showList(hits.slice(0, MAX_SHOWN), note);
    statusEl.textContent = hits.length
      ? Math.min(hits.length, MAX_SHOWN) + (hits.length > MAX_SHOWN ? " of many" : "") +
        " streets found. Use the up and down arrows to choose."
      : "No matching streets.";
  }

  function showList(items, note) {
    shown = items;
    listEl.innerHTML = items.map(function (s, i) {
      return "<li role='option' id='street-opt-" + i + "' aria-selected='false' data-i='" + i + "'>" +
        "<strong>" + esc(s.name) + "</strong>" + (s.suburb ? ", <span class='sub'>" + esc(s.suburb) + "</span>" : "") +
        "</li>";
    }).join("") + (note ? "<li class='note' role='presentation'>" + esc(note) + "</li>" : "");
    listEl.hidden = !items.length && !note;
    input.setAttribute("aria-expanded", listEl.hidden ? "false" : "true");
  }

  function closeList() {
    shown = [];
    activeIndex = -1;
    listEl.hidden = true;
    listEl.innerHTML = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function setActive(i) {
    if (!shown.length) return;
    activeIndex = (i + shown.length) % shown.length;
    Array.prototype.forEach.call(listEl.querySelectorAll("[role=option]"), function (li, k) {
      li.setAttribute("aria-selected", k === activeIndex ? "true" : "false");
      if (k === activeIndex) li.scrollIntoView({ block: "nearest" });
    });
    input.setAttribute("aria-activedescendant", "street-opt-" + activeIndex);
  }

  function chooseStreet(street, num) {
    var label = street.name + (street.suburb ? ", " + street.suburb : "");
    input.value = (num ? num + " " : "") + label;
    closeList();
    // With a house number, find the exact house; otherwise go to the street.
    if (num) geocode(input.value + ", Victoria", street);
    else goToStreet(street, "");
  }

  function goToStreet(street, prefix) {
    var label = street.name + (street.suburb ? ", " + street.suburb : "");
    handlePoint(L.latLng(street.lat, street.lon), {
      source: "search", label: label, what: "street", exact: true,
      intro: "<p class='small'>" + esc(prefix) + "Showing " + esc(label) + ". Long roads can change " +
        "manager along the way: if you mean a particular spot, tap that part of the road on the map.</p>"
    });
  }

  input.addEventListener("input", updateList);
  input.addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown") { e.preventDefault(); if (listEl.hidden) updateList(); setActive(activeIndex + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(activeIndex - 1); }
    else if (e.key === "Escape") { closeList(); }
  });
  input.addEventListener("blur", function () {
    setTimeout(function () { if (document.activeElement !== input) closeList(); }, 200);
  });
  // mousedown keeps focus in the box, so the list doesn't close before the click lands.
  listEl.addEventListener("mousedown", function (e) { e.preventDefault(); });
  listEl.addEventListener("click", function (e) {
    var li = e.target.closest("[role=option]");
    if (!li) return;
    chooseStreet(shown[+li.getAttribute("data-i")], parseQuery(input.value).num);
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
    centreOn(latlng, 17);

    // Load every council within about 500 m. The outlines are rough until a council's
    // roads load, and a boundary road can fall just outside every one of them.
    var box = latlng.toBounds(1000);
    var nearby = areas.filter(function (a) { return box.intersects(a.bounds) && outlineTouches(a, box); });
    setResult("<h2>Road details</h2>" + opts.intro + "<p>Finding the nearest road…</p>");
    Promise.all(nearby.map(ensureRoads)).then(function () {
      // Now the detailed outlines are in, find which council the point is really in.
      var area = nearby.find(function (a) { return inGeoJSON([latlng.lng, latlng.lat], a.boundary); });
      pickRoad(latlng, area, opts, nearby);
    }, function (err) {
      console.error(err);
      setResult("<h2>Road details</h2><p class='notice'>Sorry, the road data didn't load. Please try again.</p>");
    });
  }

  function pickRoad(latlng, area, opts, nearby) {
    var hit = area ? nearestRoad(latlng, area) : null;
    if (opts.source === "link") {
      // The point is on the road itself, but a boundary road may be listed under the
      // council next door, so take the closest road from any council nearby.
      nearby.forEach(function (a) {
        var h = nearestRoad(latlng, a);
        if (h && (!hit || h.metres < hit.metres - 0.5)) { hit = h; area = a; }
      });
    }
    if (!area) {
      // Use any covered road within 50 m (boundary roads).
      areas.forEach(function (a) {
        var h = nearestRoad(latlng, a);
        if (h && h.metres <= 50 && (!hit || h.metres < hit.metres)) { hit = h; area = a; }
      });
    }
    if (!area) {
      setResult("<h2>Road details</h2>" + opts.intro +
        "<p>That " + opts.what + " is outside the councils this site covers. " +
        "The list at the top of the page shows which ones are included.</p>");
      return;
    }
    if (!hit) {
      setResult("<h2>Road details</h2>" + opts.intro +
        "<p>We couldn't find a road close to that point. Tap the road on the map instead.</p>");
      return;
    }
    selectRoad(hit.layer, opts.exact ? opts.intro : opts.intro +
      "<p class='small'>Nearest road to that " + opts.what + ". If it's not the road you meant, tap the right one on the map.</p>");
    showAnswer();
  }

  // Is the answer beside the map (computers) rather than below it (phones)?
  // Must match the min-width in style.css that puts them side by side.
  function isSideBySide() {
    return window.matchMedia("(min-width: 900px)").matches;
  }

  // Move to the answer after a shared link, search or "Use my location".
  // On its own, focus() centres the panel on the screen. On a phone the panel is taller
  // than the screen, so its middle was shown and the road name was off the top.
  function showAnswer() {
    if (isSideBySide()) { resultEl.focus(); return; }
    resultEl.focus({ preventScroll: true });
    resultEl.scrollIntoView({ block: "start" });
  }

  // ---------------------------------------------------------------- use my location
  // The browser asks permission first. The location stays on the device: it's
  // only used here to find the nearest road (and in a report, if the person sends one).
  var locateBtn = document.getElementById("locate-btn");
  if (!("geolocation" in navigator)) {
    locateBtn.hidden = true;
  } else {
    locateBtn.addEventListener("click", function () {
      var labelEl = locateBtn.querySelector(".label") || locateBtn;   // keeps the pin icon
      var label = labelEl.textContent;
      locateBtn.disabled = true;
      labelEl.textContent = "Finding you…";
      setRoadHash("");
      setResult("<h2>Road details</h2><p>Finding your location…</p>");

      function done() { locateBtn.disabled = false; labelEl.textContent = label; }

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
