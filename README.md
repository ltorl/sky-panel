# Sky Panel

A small installable web app (PWA) for a ~15 × 9 cm landscape screen (5:3, e.g. 800×480):

- **Left:** a looping weather radar of the last ~2 hours around you (RainViewer).
- **Right:** the aircraft flying closest to you right now: callsign, airline, aircraft type, route, altitude, speed, distance and heading. It sits on a live map with every other plane in range.

**Live:** https://ltorl.github.io/sky-panel/

## Use

- On first load it asks for your location. You can also set it with ⚙, or in the URL: `?lat=40.69&lon=-73.95&radius=25`.
- ⤢ expands either half to the full screen; tap it again to go back to the split view.
- Tap any plane on the map to follow it instead of the nearest one.
- Install it ("Add to Home Screen" / "Install app") to run it full screen. It keeps the screen awake while it's open.

## Data

| What | Source |
| --- | --- |
| Radar | [RainViewer](https://www.rainviewer.com/api.html) |
| Aircraft positions | [adsb.lol](https://adsb.lol) (through a CORS proxy) |
| Routes, aircraft & photos | [adsbdb](https://www.adsbdb.com) |
| Base map | Esri World Dark Gray Canvas |

Between position updates the planes are moved along by dead reckoning, so they keep moving smoothly.

No build step: it's plain HTML, CSS and JS, with Leaflet in `vendor/`.
