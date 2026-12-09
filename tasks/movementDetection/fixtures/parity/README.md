# Parity fixtures

Synthetic ADS-B traces with the detections the Python prototype produces
for them. `parity.spec.js` checks that `detectAircraft` gives exactly the
same result. No real data: the traces are built with `testing/traces.js`
(seeded), registrations and addresses are made up (`HBTST1`, `4b0001`, ...).

## Format

```
{
  "name": "<scenario>",
  "config": { ...detection config (LSZE values of the spec, section 1.1) },
  "aircraft": [
    { "address", "registration"?, "aircraftType"?,
      "points": [[t, lat, lon, alt, gs, track, geom], ...] }
  ],
  "expected": [{ "kind", "time", "runway"?, "headingDeg"?, "sector"?,
                 "bearingDeg"?, "minAglFt"? }, ...]
}
```

`t` is epoch seconds, `alt` the baro altitude (`"ground"`, ft or `null`),
`geom` the geometric height (ft or `null`). Keys without a value are left
out of `expected`.

## Scenarios

| File | What it covers |
|---|---|
| circuit-three-touch-and-go | take-off, three touch-and-goes (min AGL about 0, 15 and 30 ft), full stop; the circuit stays inside the 4 km ring, so there is no bearing |
| full-stop-and-taxi | arrival from the east, stop and taxi, departure west |
| departure-west | take-off runway 30, leaving at 290 degrees |
| arrival-from-north | landing runway 30, coming from 10 degrees |
| arrival-from-east | landing runway 12, coming from 120 degrees |
| go-around-high | low approach down to 200 ft AGL: a low pass, nothing is posted |
| gap-crossing | a 700 s receiver gap on the runway splits a touch-and-go into a landing (segment end) and a take-off (segment start) |
| unknown-altitude | points without any altitude before the contact: near the field the contact is not "before air" (nothing), 1600 m out it is (landing); bearing 200 lies in a sector gap |
| wrapping-bearing | departure at 350 and arrival from 5 degrees, both in sector N (wraps through 0) |
| runway-12-ops | take-off and touch-and-go on runway 12, leaving east |

## How the expected values were produced

Once, during development, with a scratch harness outside the repository
(run with `python3 -I`):

- it imports `detect` from the prototype (`scripts/detect.py`) and splits
  each trace into segments exactly like `detect.main` (gap 600 s), then
  classifies **per segment** with `detect.classify`;
- it re-implements (copies) only `bearing`, `circmed`, the runway rule
  (`30 if 210 <= h or h < 30 else 12`, first 8 tracks for a take-off, last
  8 otherwise) and the 4 km sector scan from `scripts/dirrwy.py`, and
  applies them to the **full, unsplit** sorted points, as in spec 4.3.
  `dirrwy.py` itself was never imported or executed;
- extensions the prototype does not have, as in spec 4.3: a runway for
  touch-and-goes (landing rule), `bearingDeg = round(bearing) % 360`,
  sector names from the learned LSZE ranges (W 270-330, N 330-45, O
  45-200) and `minAglFt = round(min AGL of the contact)` for touch-and-goes;
- all point times are whole seconds, so Python's banker's rounding and
  `Math.round` cannot differ.

The same JavaScript code was also compared against the prototype on the
July 2026 LSZE extracts (not committed): all 304 raw events (kind, local
minute, address) and all runway, heading, bearing and sector values of the
113 events in the prototype's runway/sector evaluation agree.
