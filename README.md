# Sky Panel

A small installable web app (PWA) for a ~15 × 9 cm landscape screen (5:3, e.g. 800×480):

- **Left:** a looping weather radar of the last ~2 hours around you (RainViewer). Every frame's time and age is labelled along the bottom, and the frame showing is highlighted. Rain and snow are shaded by intensity: blue (light) → green → yellow → orange → red (very heavy). Each tile is decoded back to reflectivity (dBZ) using RainViewer's color table, then repainted on that scale.
- **Right:** a live map of the planes around you, with a table below it, nearest first: flight, route (e.g. JFK → DFW), aircraft type, altitude (▲ climbing / ▼ descending), speed, and distance with direction. All planes are drawn in yellow. Anything within about 3 nm is marked ✈ as overhead.

**Live:** https://ltorl.github.io/sky-panel/

## Use

- It uses the device's location: allow location access the first time. The last fix is remembered, so it starts in the right place even before GPS answers.
- To pin a location (or if the device has no GPS), put it in the URL: `?lat=40.69&lon=-73.95`. Optional: `&radius=50` (nautical miles, default 25) and `&units=metric`.
- Nothing is selected at first. Tap a plane on the map or a row in the table to select it: it is highlighted in both, with its callsign and trail on the map, and the map pans (without zooming) to keep it in view. Tap it again to deselect and return to your location.
- Install it ("Add to Home Screen" / "Install app") to run it full screen. It keeps the screen awake while it's open.

## Data

| What | Source |
| --- | --- |
| Radar | [RainViewer](https://www.rainviewer.com/api.html) |
| Aircraft positions | [adsb.lol](https://adsb.lol) (through a CORS proxy) |
| Routes | [adsbdb](https://www.adsbdb.com) |
| Base map | Esri World Dark Gray Canvas |

Between position updates the planes are moved along by dead reckoning from their last speed and heading, so the map and the distances stay current.

No build step: it's plain HTML, CSS and JS, with Leaflet in `vendor/`.
