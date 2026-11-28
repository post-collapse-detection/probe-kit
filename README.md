# probe-kit

Graduation project at İstanbul Aydın University: **Post-Collapse Life Detection for Search and Rescue**.

A low-cost probe that listens for survivors under rubble. It has a geophone, a microphone and a CO₂ sensor, and runs a small sound model (TinyML) on the board itself. It only sends the short result over LoRa to a gateway, which passes it to an offline Android app over Bluetooth. Phones share alerts with each other without internet.

## Repo layout

| Folder | What's in it | Owner |
|---|---|---|
| `firmware/` | ESP32-S3 code for the probe, the gateway and the range test (PlatformIO) | Elham, Ahmed, Mohammed |
| `ml/` | Sound dataset scripts, model training, INT8 export | Yousef |
| `app/` | Flutter Android app (BLE + phone-to-phone sync) | Omar |
| `simulator/` | Web simulator and simulator dashboard (TypeScript, React, Leaflet). [Open it online](https://post-collapse-detection.github.io/probe-kit/) | Yousef |
| `field-tests/` | LoRa range test logs, analysis, test pile notes | Mohammed |
| `docs/` | Message format, test plans, notes | everyone |

Start with [`docs/message-format.md`](docs/message-format.md). Every part of the system (probe, gateway, app, simulator) has to agree on it.

## Hardware

- 3 × Heltec WiFi LoRa 32 V4.3 (ESP32-S3R8, SX1262, 863–870 MHz): 1 gateway with OLED, 1 probe, 1 spare
- SM-24 geophone + ADS1115, INMP441 I2S mic, Sensirion SCD41
- LoRa band 869.40–869.65 MHz, max 500 mW e.r.p., ≤10% duty cycle (BTK)

## Team

- Yousef H. Y. Ayesh (team lead): sound model, simulator
- Omar Khan Zadran: mobile app and sync
- Ahmed Shadid: probe and gateway build
- Elham Ajmal: sensors and firmware
- Mohammed A K Alhamss: radio tests and test rubble pile

Advisor: Asst. Prof. Dr. Tülay Özden

## How we work

### This repo is public

Anyone on the internet can read it, including the full history. **Never push:**

- passwords, Wi-Fi passwords, API keys or tokens (put them in a `.env` file, it's ignored)
- student IDs, phone numbers, personal emails or any personal info
- sound recordings, photos or videos of people
- TÜBİTAK or university forms, invoices, or anything signed

Not sure? Put it in the Drive and ask first. Pushed something by mistake? Tell Yousef right away. Deleting it in a new commit is not enough, it stays in the history.

### Rules

- Nobody pushes straight to `main`. Everything goes through a pull request.
- **Never `git push --force` to `main`.**
- One task per branch. Keep it small and merge within a few days.
- Every pull request needs at least one approval before merging.
- Changing the message format? Update `docs/message-format.md` in the same pull request, and both Yousef and Omar approve it.
- Merge with **Squash and merge**, then delete the branch.
- Big files stay out of git: datasets, recordings and checkpoints go in the team Drive folder **probe-kit data** (link in the group chat).

### Steps

```bash
# 1. start from the latest main
git checkout main
git pull

# 2. make a branch: folder/what-you-are-doing
git checkout -b app/ble-scan

# 3. work, then commit
git add .
git commit -m "scan for the gateway over ble"

# 4. push the branch
git push -u origin app/ble-scan
```

5. On GitHub, open a pull request. Write 1–2 lines: what it does and how you tested it.
6. Someone reviews it. Fix comments and push again on the same branch.
7. Squash and merge, delete the branch, and start the next task from step 1.

Branch prefixes: `firmware/`, `ml/`, `app/`, `sim/`, `tests/`, `docs/`.

### If something goes wrong

Broke `main` by accident? Don't panic and don't force-push. Tell the group, and we'll revert the commit.
