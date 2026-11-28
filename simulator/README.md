# simulator

Web simulator and simulator dashboard (TypeScript, React, Leaflet).

Runs 50+ virtual probes on a real collapse site and shows what a rescue team would see: probes, gateways, radio links, alerts and scores. Each virtual probe sends the same bytes as the real probe (see `docs/message-format.md`), always marked as simulated. The rescuers' screen in the field is the phone app, not this.

Online version: https://post-collapse-detection.github.io/probe-kit/ (rebuilt on every push to `main` that touches `simulator/`).

## Two tabs

- **Antakya site**: 50 probes and 2 gateways on central Antakya after the 2023 earthquake. Click a probe or alert for details, add or move probes and gateways, change the spreading factor and copy every packet as CSV. Layers lets you switch between the night street map and the Copernicus satellite map.
  - **After an alert:** send a team to check, then close it as survivor found, false alarm or nothing heard. False alarms and "nothing heard" come back if the probe alerts again.
  - **Score graph** of the selected probe over the last 15 minutes.
  - **Report rate:** ask a probe to report every 10 s for 10 minutes. This goes out as a CONFIG downlink and the probe confirms with a HELLO. Alerts are ACKed by the gateway, so the probe stops its fast repeats (see `docs/message-format.md`).
  - **Silence 5 min:** machines and sirens off, rescuers call out, survivors answer. Less noise means fewer false alarms.
  - **Run score (answer key):** survivors found, missed and out of range, true and false alerts, and time from first sound to first alert, checked against where the made-up survivors are.
- **Our kit: test yard**: our one probe, the test rubble pile and the gateway at 50 m or 200 m. Pick the rubble, probe position, distance and spreading factor, then send 500 packets like the real field test. Shows a cross-section of the pile and what the phone app would show.

Map symbols and how to use it are in the symbols guide (shared doc).

## Run it

```bash
cd simulator
npm install
npm run dev       # http://localhost:5173
npm test          # engine, downlink and test yard tests (T-01, T-03 to T-06 in the report)
npm run build     # static site in dist/
```

Browser test (clicks through every control on both tabs):

```bash
pip install playwright && playwright install chromium
npm run build && python -m http.server 4303 -d dist   # in one terminal
python tests/e2e.py                                   # in another
```

## Map data

The site is central Antakya. Buildings, streets and the river come from the Copernicus EMS damage grading for the 6 February 2023 earthquake (EMSR648, AOI11 Antakya, Grading Monit01). Copernicus maps building blocks, so one outline is often a whole block.

```bash
# vector data -> public/data/antakya.json
python tools/build_site.py <unzipped EMSR648_AOI11_GRA_MONIT01 folder> public/data/antakya.json

# satellite base map -> public/data/antakya-copernicus.jpg
pip install pymupdf pillow numpy
python tools/build_imagery.py EMSR648_AOI11_GRA_MONIT01_r1_RTP01_v2.pdf public/data/antakya-copernicus.jpg
```

Damage grades and imagery are real. Probes, gateways and survivors are made up for training.

## Code

- `src/engine/`: message format, LoRa airtime, 10% airtime limit, radio model, sensing, score, the run itself, CSV
- `src/ui2/`: the app (map, sidebar, test yard, cross-section, phone preview)
- `tools/`: scripts that build the map data
- `tests/`: browser test

## What is a placeholder

- Rubble losses in `src/engine/radio.ts` until the field tests (T-09) give real numbers. Until then the test yard results are practice, not findings.
- The classifier confusion matrix in `src/engine/sensing.ts` until model v1 is evaluated (T-07).
