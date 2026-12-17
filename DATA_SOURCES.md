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

## 4. Background map and address search (third party)

- Map tiles: OpenStreetMap (`tile.openstreetmap.org`). Attribution required. Their tile usage policy allows light use; if traffic grows, switch to another tile provider.
- Address search: Nominatim (`nominatim.openstreetmap.org`). Usage policy: at most 1 request per second, no search-as-you-type, attribution required. The site only searches when the Search button is pressed.
- Later: consider Vicmap Address as a Victorian government alternative for search.

## 5. Contacts (`docs/data/contacts.json`)

Entered from search results of the official sites. **Not yet checked by a person on the live pages**,
so `verified` is `false` and the site shows a warning.

- Nillumbik Shire Council: 03 9433 3111, nillumbik@nillumbik.vic.gov.au. Check at https://www.nillumbik.vic.gov.au/Contact-us
- Department of Transport and Planning: 13 11 70 (24 hours) and online form. Check at https://transport.vic.gov.au/contact-us/road-issues-and-enquiries
