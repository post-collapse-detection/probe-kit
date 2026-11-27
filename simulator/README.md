# simulator

Web simulator and dashboard (TypeScript, React, Leaflet).

Runs 50+ virtual probes on a map of a collapse site. Each one sends the same bytes as the real probe (see `docs/message-format.md`), so the app and dashboard can be tested without hardware. Radio loss will be tuned from our real LoRa tests.

## Run it

```bash
cd simulator
npm install
npm run dev     # http://localhost:5173
npm test        # engine tests (T-01, T-03 to T-06 in the report)
```

## Map data

The site is central Antakya. Buildings, streets and the river come from the Copernicus EMS damage grading for the 6 February 2023 earthquake (EMSR648, AOI11 Antakya, Grading Monit01). Copernicus maps building blocks, so one outline is often a whole block. To rebuild `public/data/antakya.json` from the vector package:

```bash
python tools/build_site.py <unzipped EMSR648_AOI11_GRA_MONIT01 folder> public/data/antakya.json
```

Damage grades are real. Probes, gateways and survivors are made up for training.

## What is a placeholder

- Rubble losses in `src/engine/radio.ts` until the field tests (T-09) give real numbers.
- The classifier confusion matrix in `src/engine/sensing.ts` until model v1 is evaluated (T-07).
