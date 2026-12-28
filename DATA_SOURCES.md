# Data sources

Checked 17 December 2026 by downloading each dataset and reading its catalogue record.
"Verified" means confirmed from the live data or official catalogue. Anything else is labelled.

## 1. Vicmap Transport: Road Line

- Catalogue: https://discover.data.vic.gov.au/dataset/vicmap-transport-road-line
- Publisher (per DataVic record): Department of Transport and Planning
- Licence: Creative Commons Attribution 4.0 International (verified from DataVic API)
- Accessed via: WFS at `https://opendata.maps.vic.gov.au/geoserver/wfs`, layer `open-data-platform:tr_road` (verified)
- Fields used (verified):
  - `ezi_road_name_label`: road name, e.g. "Main Hurstbridge Road"
  - `feature_type_code`: `road`, `bridge`, `tunnel`, `connector`, `roundabout`, `ford` are kept; `trail` and `foot_bridge` are dropped
  - `responsible_auth_code`: responsible road authority. Council roads carry the council's `lga_code` (356 = Nillumbik, 303 = Banyule, 377 = Yarra Ranges: verified by matching against the LGA layer). Blank for state roads and for roads on no council list.
  - `ufi`: segment id, used in the review list
  - `class_code` and `road_seal`: used for councils whose roads aren't coded (see below). **What each class code officially means is not verified**; the rule was tested against Nillumbik, where the answer is known.
- Authority code coverage (Dec 2026): Nillumbik 64% of non-state segments; Banyule, Manningham, Whittlesea, Darebin, Boroondara, Whitehorse, Maroondah and Yarra all 0 to 1%.
- Code 195 appears on roads inside cemeteries (Fawkner area in Merri-bek, Templestowe in Manningham, plus Yarra Ranges and Darebin). Who it represents is **not verified**; we treat it as "not council".
- **Not verified:** the meaning of non-council codes (e.g. 195, 193, 343 appear in the wider download). The official authority code table was not found on the WFS server. We don't rely on these codes.
- Note: `responsible_auth_code` was only filled in for part of the download area (mostly Nillumbik). Check coverage for each new council: `03_build.py` prints it.

## 2. Vicmap Admin: Local Government Area (LGA) Polygon Aligned to Property

- Catalogue: https://discover.data.vic.gov.au/dataset/vicmap-admin-local-government-area-lga-polygon-aligned-to-property
- Publisher (per DataVic record): Department of Transport and Planning
- Licence: Creative Commons Attribution 4.0 International (verified from DataVic API)
- Accessed via: same WFS, layer `open-data-platform:lga_polygon` (verified)
- Fields used (verified): `lga_name` (e.g. "NILLUMBIK"), `lga_code` (e.g. "356")

## 3. DTP Managed Roads

- Catalogue: https://opendata.transport.vic.gov.au/dataset/dtp-managed-roads
- Description: freeways, arterial roads and non-arterial state roads managed by DTP on behalf of the Head, Transport for Victoria
- Licence: Creative Commons Attribution 4.0 (verified from the DTP open data API). Some data.gov.au mirrors show CC BY 3.0 AU; we use the publisher's own record.
- Catalogue record last modified: 10 March 2026. Stated update frequency: quarterly (from search results, not checked on the page).
- Accessed via: CKAN API `package_show?id=dtp-managed-roads`, GeoJSON resource (download URL is looked up each run)
- Fields present (verified): `DEC_NAME`, `DEC_TYPE`, `RD_NAME`, `RD_TYPE`, `LOCAL_NAME`, `CLASSN`, `RMACLASS`, `RD_NUM`, `LOCALITY` and others. Only the line geometry is used for now.

## 4. Parks and Conservation Reserves (PARKRES)

- Catalogue: https://discover.data.vic.gov.au/dataset/parks-and-conservation-reserves-parkres
- Publisher (per DataVic record): Department of Energy, Environment and Climate Action
- Licence: Creative Commons Attribution 4.0 International (verified from DataVic API). Record last modified 8 Dec 2026.
- Accessed via: same WFS, layer `open-data-platform:parkres` (verified)
- Fields used (verified): `name` (e.g. "Warrandyte State Park"), `manager`. Values seen in our area: Parks Victoria, Parks Victoria as COM, Parks Victoria MSA Schedule 4 Third Party Land, Committee of Management, DEECA, Melbourne Water Corporation, Other Government Authority.

## 4a. Public Land Management (PLM25): state forests

- Catalogue: https://discover.data.vic.gov.au/dataset/public-land-management-plm25
- Licence: Creative Commons Attribution 4.0 International (verified from DataVic API on 18 Dec 2026).
- Accessed via: same WFS, layer `open-data-platform:plm25` (verified)
- Why: PARKRES leaves out state forests, which cover about 1,950 km2 of Yarra Ranges and Murrindindi.
- Used: only polygons with `mmtgen` = "STATE FOREST" and `mng_spec` = "DEECA" (1,121 polygons, 35 forests in the download area). Name from `label` (e.g. "Marysville State Forest"). Five state forest polygons managed by others (3 Parks Victoria, 1 Dept of Education, 1 statutory authority) are left out.
- Where PARKRES and a state forest overlap (about 1.4 km2), the PARKRES park is used.
- Not used yet: other PLM25 land (creek frontages, water production land, plantations).
- Vicmap road fields also now used: `road_status` ("P" left off the map; **GUESS** that P = proposed) and `class_code` 0 treated as freeway (**GUESS**, consistent with every freeway segment checked).

## 5. Background map and address search (third party)

- Map tiles: OpenStreetMap (`tile.openstreetmap.org`). Attribution required. Their tile usage policy allows light use; if traffic grows, switch to another tile provider.
- Address search: Nominatim (`nominatim.openstreetmap.org`). Usage policy: at most 1 request per second, no search-as-you-type, attribution required. The site only searches when the Search button is pressed.
- Later: consider Vicmap Address as a Victorian government alternative for search.

## 6. Contacts (`docs/data/contacts.json`)

**Main source for the 60 councils added on 28 Dec 2026:** Local Government Victoria's "Victorian Local
Government Contacts - December 2026" spreadsheet (updated 15 Dec 2026), linked from
https://www.vic.gov.au/local-government-contacts-and-information. It gives each council's phone and email.
Its phone numbers match 18 of the 19 councils added earlier (Hobsons Bay differs), and its emails match except Murrindindi.

After-hours arrangements and contact page links came from web searches of each council's own website. The pages
weren't opened directly, so all 60 are `verified: false` until a person checks them. Points to check:

- Council website used instead of the spreadsheet's number (spreadsheet number in brackets): Moyne (03 5568 0555),
  Strathbogie (03 5795 0000), Towong (02 6071 5100), Indigo (03 5728 8000).
- Greater Geelong: email is from a notice on the council's site; the spreadsheet has COGGRecords@geelongcity.vic.gov.au.
- After hours left blank because none was confirmed: Alpine, Bass Coast, Greater Bendigo, Greater Shepparton, Queenscliffe.
- After hours left blank because the council's own pages disagree: Gannawarra (0409 022 920 or the main number),
  Hindmarsh roads (0467 150 141 or 0428 322 835).
- Separate after-hours numbers found but not shown, because a wrong one is worse than none (add once a person confirms
  them): Hepburn 0419 583 573, Pyrenees 1300 797 363, Swan Hill 03 5032 0322, Wangaratta 03 5722 8102 (other pages
  give the main number), Yarriambiack 0427 511 550.
- Port Phillip: the spreadsheet says it has no general email. Boroondara: the spreadsheet lists
  boroondara@boroondara.vic.gov.au (not added, because that entry was confirmed by hand without an email).
- Melton and Maribyrnong: emails added from the spreadsheet.

Earlier entries:

Entered from search results of the official sites. **Not yet checked by a person on the live pages**,
so `verified` is `false` and the site shows a warning.

- Nillumbik Shire Council: 03 9433 3111, nillumbik@nillumbik.vic.gov.au. Check at https://www.nillumbik.vic.gov.au/Contact-us
- Nillumbik after hours: 03 9433 3334. Same source and status.
- Banyule City Council: 03 9490 4222, enquiries@banyule.vic.gov.au. Check at https://www.banyule.vic.gov.au/Contact-us
- Manningham Council: 03 9840 9333, manningham@manningham.vic.gov.au. Check at https://www.manningham.vic.gov.au/contact-us
Confirmed by hand on 18 Dec 2026 (`verified: true` in contacts.json):
- City of Whittlesea: 03 9217 2170, info@whittlesea.vic.gov.au. After hours: same number, after-hours team handles urgent matters.
- Darebin City Council: 03 8470 8888, mailbox@darebin.vic.gov.au. After hours: 03 8470 8889 (separate urgent line).
- City of Boroondara: 03 9278 4444, also 24/7 for emergencies. **No email listed.**
- Whitehorse City Council: 03 9262 6333, customer.service@whitehorse.vic.gov.au. After hours: same number.
- Maroondah City Council: 1300 88 22 33, maroondah@maroondah.vic.gov.au. After hours: same number.
- City of Yarra: 03 9205 5555, info@yarracity.vic.gov.au. After hours: same number, follow the prompts.

- No after-hours numbers found for Banyule or Manningham (not yet confirmed).
- Parks Victoria: 13 1963, info@parks.vic.gov.au. Check at https://www.parks.vic.gov.au/contact-us
- Melbourne Water: 131 722 (urgent issues). No general email used. Check at https://www.melbournewater.com.au/about/contact-us
- Yarra Ranges Council: 1300 368 333 (also the after-hours emergency line), mail@yarraranges.vic.gov.au. The council's contact page reportedly gives 9294 6905 as a backup if the main line has problems (not used). Check at https://www.yarraranges.vic.gov.au/Contact
- Murrindindi Shire Council: 03 5772 0333 (same number for the after-hours service), customer@murrindindi.vic.gov.au. Check at https://www.murrindindi.vic.gov.au/Connect/Contact-Us/Contact-Details
- DEECA, for state forest roads: 136 186. Forest Fire Management Victoria's "Before you travel" page says hazards can be reported on this number. It's DEECA's general customer line, not a dedicated road-defect line. Check at https://www.ffm.vic.gov.au/visiting-state-forests/forest-and-road-closures
- DEECA for other land (PARKRES manager "DEECA"): no contact shown.
- Department of Transport and Planning: 13 11 70 (24 hours) and online form. Check at https://transport.vic.gov.au/contact-us/road-issues-and-enquiries
