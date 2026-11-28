# Message format (draft v1)

What the probe sends to the gateway over LoRa, and how the gateway passes it on to the phone.

The simulator uses the **same format** so the app and the simulator dashboard only need one decoder. But simulated messages are always **marked** (see [Real vs simulated](#real-vs-simulated)), so a fake alert can never be mistaken for a real one.

Change this doc first, then the code.

## Why binary and small

We're on 869.40–869.65 MHz with a 10% duty cycle (360 s of airtime per hour). A 24-byte packet at 125 kHz takes about:

| SF | Airtime | Max packets / hour at 10% |
|---|---|---|
| 7 | 62 ms | ~5800 |
| 9 | 206 ms | ~1750 |
| 10 | 371 ms | ~970 |
| 12 | 1483 ms | ~240 |

So one probe at SF10 can report every 30 s with lots of room left. JSON would be 5–8× bigger, which is why the radio packet is binary.

## Message types

| `type` | Name | When |
|---|---|---|
| `0x01` | REPORT | every 30 s, and right away on an alert |
| `0x02` | HELLO | at boot, then every 10 min |
| `0x03` | ACK | gateway → probe, right after an alert REPORT it heard |
| `0x04` | CONFIG | phone → gateway → probe, change report interval or threshold |

Anything with an unknown `version` or `type` gets dropped and logged. All packets are little-endian (the ESP32 default) with no padding. We rely on LoRa's built-in CRC, so there's no extra checksum. No encryption in v1.

Every packet starts with the same 10-byte header:

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `version` | u8 | `1` for now |
| 1 | 1 | `type` | u8 | see table above |
| 2 | 2 | `probe_id` | u16 | real probes: 1–999, simulator: 1000+ |
| 4 | 2 | `seq` | u16 | +1 every packet (any type), wraps at 65535 |
| 6 | 4 | `uptime_s` | u32 | seconds since boot (the probe has no clock) |

## `REPORT` (24 bytes)

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 10 | header | | `type` = `0x01` |
| 10 | 1 | `score` | u8 | Survivor Confidence Score 0–100, `255` = still warming up |
| 11 | 1 | `top_class` | u8 | most frequent class in this report, see table below |
| 12 | 1 | `top_conf` | u8 | model confidence for `top_class`, 0–100 |
| 13 | 1 | `class_mask` | u8 | bit *n* set = class *n* was seen at least once in this report |
| 14 | 1 | `window_s` | u8 | how many seconds this report covers (normally 10) |
| 15 | 1 | `tap_count` | u8 | 1 s windows classified as tapping |
| 16 | 2 | `vib_rms` | u16 | geophone RMS in raw ADS1115 counts, see [Vibration units](#vibration-units) |
| 18 | 2 | `co2_ppm` | u16 | latest SCD41 reading, `0xFFFF` = no reading |
| 20 | 2 | `co2_trend` | i16 | change in ppm over the last 10 min |
| 22 | 1 | `battery` | u8 | percent, 0–100 |
| 23 | 1 | `flags` | u8 | see below |

### Classes

| Value | Class |
|---|---|
| 0 | silence |
| 1 | tapping |
| 2 | voice |
| 3 | falling debris |
| 4 | machinery |
| 5 | siren / background |
| 255 | none |

The same order is used for the model output in `ml/`.

### Flags

| Bit | Meaning |
|---|---|
| 0 | low battery (< 15%) |
| 1 | mic fault |
| 2 | geophone fault |
| 3 | CO₂ sensor fault |
| 4 | alert: `score` ≥ alert threshold (60 for now) |
| 5 | test mode (bench or test pile, not a real search) |
| 6 | **simulated**, set only by the simulator, never by real firmware |
| 7 | reserved, send 0 |

## `HELLO` (17 bytes)

Lets the app show a probe right after it's switched on, and tells it what the probe is running.

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 10 | header | | `type` = `0x02` |
| 10 | 1 | `fw_major` | u8 | firmware version |
| 11 | 1 | `fw_minor` | u8 | |
| 12 | 1 | `sensors_ok` | u8 | bit 0 mic, bit 1 geophone, bit 2 CO₂ (set = working at boot) |
| 13 | 1 | `ads_gain` | u8 | ADS1115 gain setting 0–5 (needed to turn `vib_rms` into real units) |
| 14 | 1 | `report_interval_s` | u8 | normally 30 |
| 15 | 1 | `alert_threshold` | u8 | normally 60 |
| 16 | 1 | `flags` | u8 | same bits as REPORT (test mode, simulated, ...) |

Sent at boot and repeated every 10 min, so a phone that connects later still gets it.

## Downlinks: `ACK` and `CONFIG`

The gateway can only reach a probe in a short gap: **after every packet it sends, the probe listens for about 1 s** (like LoRaWAN's RX1 window). The rest of the time its radio only transmits, which saves battery. The gateway that heard the packet best answers in that gap with at most one downlink:

1. a waiting `CONFIG` for that probe, if there is one, otherwise
2. an `ACK`, if the packet was a REPORT with the alert flag.

In a downlink header, `probe_id` is the probe it's **for**, and `seq` / `uptime_s` are the **gateway's** own. Downlinks count against the gateway's 10% airtime too, and while the gateway is sending it can't hear anyone.

### `ACK` (14 bytes)

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 10 | header | | `type` = `0x03` |
| 10 | 2 | `acked_seq` | u16 | `seq` of the packet being confirmed |
| 12 | 1 | `gateway_id` | u8 | |
| 13 | 1 | `flags` | u8 | bit 6 = simulated, rest 0 |

**What the probe does with it:** while in alert, it repeats the REPORT every 10 s **until it gets an ACK**, then drops back to the normal interval. Any downlink received in the gap (a CONFIG too) counts as the ACK. A new alert (score drops below the threshold, then goes over again) starts the fast repeats again.

### `CONFIG` (16 bytes)

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 10 | header | | `type` = `0x04` |
| 10 | 1 | `report_interval_s` | u8 | normally 30 |
| 11 | 1 | `alert_interval_s` | u8 | normally 10 |
| 12 | 1 | `alert_threshold` | u8 | normally 60 |
| 13 | 1 | `duration_min` | u8 | how long it lasts, `0` = until the probe restarts |
| 14 | 1 | `config_id` | u8 | +1 for every new CONFIG, so a repeat isn't applied twice |
| 15 | 1 | `flags` | u8 | bit 6 = simulated, rest 0 |

**Confirming it:** the probe applies it and sends a **HELLO** right away. HELLO already carries `report_interval_s` and `alert_threshold`, so the phone sees the change took effect without a new message type. Until that HELLO arrives, the phone keeps the CONFIG waiting and the gateway sends it again in the next gap. When `duration_min` runs out, the probe goes back to normal and sends a HELLO again.

The probe still never goes over 10% airtime, whatever the CONFIG says.

Example ACK (probe 1003, gateway seq 9, gateway uptime 1234 s, confirming seq 41, gateway 1, simulated):

```
01 03 eb 03 09 00 d2 04 00 00 29 00 01 40
```

Example CONFIG (every 10 s for 10 min, config 1):

```
01 04 eb 03 0a 00 d8 04 00 00 0a 0a 3c 0a 01 00
```

## When the probe sends

- **REPORT every 30 s**, covering the last 10 s of windows. The real gap is 30 s ± a random 0–3 s, so probes that start at the same time don't keep colliding.
- **On an alert**, a REPORT goes out right away, then every 10 s while the alert flag stays on, until an ACK comes back. After the ACK it goes back to every 30 s.
- A CONFIG can change these intervals for a while (see [Downlinks](#downlinks-ack-and-config)).
- The probe tracks its own airtime and never goes over 10% in any hour.
- The SCD41 runs in its **low-power periodic mode** (one reading every ~30 s), which matches the report rhythm and uses much less power than the 5 s mode.

Why 30 s works:

- **Alert time:** an alert reaches the gateway within ~10 s of the sound, so the 60 s target is met.
- **Battery:** the radio takes ~0.4 s per report. Most of the power goes to listening and running the model, not to sending.

## Survivor Confidence Score

Computed on the probe from three pieces of evidence, each 0–1:

- `s`, **sound**: average of P(tapping) + P(voice) from the model over the report windows
- `v`, **vibration**: share of windows where the geophone shows a tap-like impulse above its background level
- `c`, **CO₂**: rising CO₂, `clamp(co2_trend / 100, 0, 1)` (+100 ppm in 10 min counts as full)

```
score = 100 × (1 − (1 − s) × (1 − 0.5·v) × (1 − 0.3·c))
```

This "noisy-OR" mix means **any one strong sign can raise the score**, and signs that agree push it higher. Weights are a starting point; we tune them on test-pile recordings.

| Situation | s | v | c | Score |
|---|---|---|---|---|
| Clear voice, nothing else | 0.9 | 0 | 0 | 90 (alert) |
| Tapping on mic and geophone | 0.6 | 0.7 | 0 | 74 (alert) |
| Weak tapping + rising CO₂ | 0.4 | 0.5 | 0.6 | 63 (alert) |
| Geophone only (could be falling debris) | 0 | 1 | 0 | 50 at most, no alert |
| CO₂ only | 0 | 0 | 1 | 30 at most, no alert |
| Quiet | 0.02 | 0 | 0.1 | 5 |

Why not a plain weighted average (e.g. 60/25/15)? With an average, a clear voice and nothing else only reaches 54 and never alerts, because a voice barely moves the geophone. The CO₂ cap comes from Zhang et al. (2018), where CO₂ alone gave many false positives.

## Vibration units

`vib_rms` stays in raw ADC counts. To turn it into ground velocity:

```
volts    = counts × LSB(ads_gain)            # from the ADS1115 datasheet, e.g. 0.125 mV at ±4.096 V
velocity = volts / S_eff                     # m/s
```

The SM-24's open-circuit sensitivity is 28.8 V/(m/s). Our 1.2 kΩ damping resistor lowers it, so `S_eff` is measured once by Elham during calibration and stored in the app. The firmware never needs to change for this.

## Example

Probe 3, packet 1042, 5430 s after boot. Score 78, mostly tapping (91%), tapping and voice both heard, 6 tapping windows out of 10. CO₂ 812 ppm and up 35 ppm in 10 min, battery 64%, alert on.

```
01 01 03 00 12 04 36 15 00 00 4e 01 5b 06 0a 06 9c 01 2c 03 23 00 40 10
```

HELLO from the same probe at boot (firmware 1.0, all sensors OK, gain 1, 30 s, threshold 60):

```
01 02 03 00 00 00 0c 00 00 00 01 00 07 01 1e 3c 00
```

Python, for checking things quickly:

```python
import struct
HEADER = "<BBHHI"                     # 10 bytes
REPORT = "<BBHHIBBBBBBHHhBB"          # 24 bytes
HELLO  = "<BBHHIBBBBBBB"              # 17 bytes

raw = bytes.fromhex("01 01 03 00 12 04 36 15 00 00 4e 01 5b 06 0a 06 9c 01 2c 03 23 00 40 10")
print(struct.unpack(REPORT, raw))
# (1, 1, 3, 1042, 5430, 78, 1, 91, 6, 10, 6, 412, 812, 35, 64, 16)
```

## Gateway → phone (BLE)

The gateway doesn't decode anything. It forwards the packet as received and adds 4 bytes at the end:

| Field | Size | Type | Notes |
|---|---|---|---|
| packet | 24 or 17 | bytes | exactly as received (byte 1 tells the type) |
| `rssi` | 2 | i16 | dBm |
| `snr_q` | 1 | i8 | SNR × 4 (0.25 dB steps) |
| `gateway_id` | 1 | u8 | in case we ever use two |

Up to 28 bytes as one BLE notification. The default BLE MTU only fits 20 bytes, so **the app must call `requestMtu` (e.g. 64) after connecting**. Android supports this fine.

The phone adds `received_at` from its own clock. That's the only real timestamp in the system.

### Duplicates

The same packet can arrive twice (or reach two phones). Dedup key: `probe_id + uptime_s + seq`. If `uptime_s` suddenly goes down, the probe rebooted.

## Phone ↔ phone (Nearby Connections)

Phones share already-decoded JSON, since size doesn't matter much there:

```json
{
  "v": 1,
  "type": "report",
  "probe_id": 3,
  "seq": 1042,
  "uptime_s": 5430,
  "score": 78,
  "top_class": "tapping",
  "top_conf": 91,
  "classes": ["tapping", "voice"],
  "tap_count": 6,
  "vib_rms": 412,
  "co2_ppm": 812,
  "co2_trend": 35,
  "battery": 64,
  "flags": ["alert"],
  "simulated": false,
  "rssi": -97,
  "snr": 6.5,
  "gateway_id": 1,
  "received_at": "2026-11-24T03:15:00+03:00",
  "from_phone": "omar-a52"
}
```

The simulator can also output this JSON for logs and CSV export.

## Real vs simulated

Same format on purpose: one decoder, and the app gets tested on exactly what it will see in the field. But a simulated alert must never look like a real one. So:

- The simulator **always** sets flag bit 6 and uses `probe_id` 1000 or higher. Real firmware never does either.
- The app treats a message as simulated if **either** is true, shows a clear **SIM** label, and keeps simulated data in its own list.
- Simulated messages are **not shared** with other phones unless the phone is in training mode.
- Test-pile runs with the real probe use flag bit 5 (test mode), so test data is labeled too.

## Notes for the simulator

With many probes on one channel, LoRa packets collide (nobody listens before sending). At SF10 with 50 probes reporting every 30 s, only about 30% of packets would get through. At SF7 it's about 80%. The simulator should model this, and it's a real finding for the report: multi-probe sites need SF7 or longer intervals.

## Still open

- Final score weights and the alert threshold, after test-pile recordings (Yousef + Elham)
- `S_eff` for the geophone after calibration (Elham)
- How the geophone "tap-like impulse" is detected (simple threshold first, Elham)
- How the phone picks which gateway answers when two heard the same packet (the simulator uses the one with the best RSSI; our kit has one gateway, so it doesn't matter yet)
