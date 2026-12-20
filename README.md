# Sky Panel

A small installable web app (PWA) for a ~15 × 9 cm landscape screen (5:3, e.g. 800×480):

- **Left:** a looping weather radar of the last ~2 hours around you (RainViewer). Every frame's time and age is labelled along the bottom, and the frame showing is highlighted. Rain and snow are shaded by intensity: blue (light) → green → yellow → orange → red (very heavy). Each tile is decoded back to reflectivity (dBZ) using RainViewer's color table, then repainted on that scale.
- **Right:** the aircraft flying closest to you right now: callsign, airline, aircraft type, route, altitude, speed, distance and heading. It sits on a live map with every other plane in range.

**Live:** https://ltorl.github.io/sky-panel/

## Use

- It uses the device's location: allow location access the first time. The last fix is remembered, so it starts in the right place even before GPS answers.
- To pin a location (or if the device has no GPS), put it in the URL: `?lat=40.69&lon=-73.95`. Optional: `&radius=50` (nautical miles, default 25) and `&units=metric`.
- Tap any plane on the map to follow it instead of the nearest one.
- Install it ("Add to Home Screen" / "Install app") to run it full screen. It keeps the screen awake while it's open.

## Data

| What | Source |
| --- | --- |
| Radar | [RainViewer](https://www.rainviewer.com/api.html) |
| Aircraft positions | [adsb.lol](https://adsb.lol) (through a CORS proxy) |
| Routes, aircraft & photos | [adsbdb](https://www.adsbdb.com) |
| Base map | Esri World Dark Gray Canvas |

Between position updates the planes are moved along by dead reckoning and animated every frame. Fresh reports ease into place, and the map glides to keep you and the plane in view. It stops following for 20 seconds after you pan or zoom it yourself.

No build step: it's plain HTML, CSS and JS, with Leaflet in `vendor/`.
