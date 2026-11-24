# Message format (draft v1)

What the probe sends to the gateway over LoRa, and how the gateway passes it on to the phone. The simulator sends the exact same bytes, so the app can't tell a fake probe from a real one.

This is a first draft. Change it here first, then in the code.

## Why binary and small

We're on 869.40–869.65 MHz with a 10% duty cycle (360 s of airtime per hour). A 24-byte packet at 125 kHz takes about:

| SF | Airtime | Max packets / hour at 10% |
|---|---|---|
| 7 | 62 ms | ~5800 |
| 9 | 206 ms | ~1750 |
| 10 | 371 ms | ~970 |
| 12 | 1483 ms | ~240 |

So even at SF10 we can send a report every 30 s with lots of room left. JSON would be 5–8× bigger, which is why the radio packet is binary.

## Radio packet: `REPORT` (24 bytes)

Little-endian (the ESP32 default). No padding.

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `version` | u8 | `1` for now |
| 1 | 1 | `type` | u8 | `0x01` = REPORT |
| 2 | 2 | `probe_id` | u16 | set in firmware per board; simulator uses 1000+ |
| 4 | 2 | `seq` | u16 | +1 every packet, wraps at 65535 |
| 6 | 4 | `uptime_s` | u32 | seconds since boot (the probe has no clock) |
| 10 | 1 | `score` | u8 | Survivor Confidence Score 0–100, `255` = still warming up |
| 11 | 1 | `top_class` | u8 | most frequent class in this report, see table below |
| 12 | 1 | `top_conf` | u8 | model confidence for `top_class`, 0–100 |
| 13 | 1 | `class_mask` | u8 | bit *n* set = class *n* was seen at least once in this report |
| 14 | 1 | `window_s` | u8 | how many seconds this report covers (normally 10) |
| 15 | 1 | `tap_count` | u8 | 1 s windows classified as tapping |
| 16 | 2 | `vib_rms` | u16 | geophone RMS, raw ADS1115 counts (units fixed after calibration) |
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
| 6–7 | reserved, send 0 |

### When the probe sends

- Every **30 s** normally, covering the last 10 s of windows.
- **Right away** when the alert flag turns on, then every 10 s while it stays on.
- Always checks its own airtime budget first and never goes over 10%.

### Other types (later)

`0x02` ACK from gateway, `0x03` CONFIG (change interval or threshold). Not in v1. Anything with an unknown `version` or `type` gets dropped and logged.

We rely on LoRa's built-in CRC, so there's no extra checksum. No encryption in v1.

## Example

Probe 3, packet 1042, 5430 s after boot. Score 78, mostly tapping (91%), tapping and voice both heard, 6 tapping windows out of 10. CO₂ 812 ppm and up 35 ppm in 10 min, battery 64%, alert on.

```
01 01 03 00 12 04 36 15 00 00 4e 01 5b 06 0a 06 9c 01 2c 03 23 00 40 10
```

Python, for checking things quickly:

```python
import struct
FMT = "<BBHHIBBBBBBHHhBB"   # 24 bytes
raw = bytes.fromhex("01 01 03 00 12 04 36 15 00 00 4e 01 5b 06 0a 06 9c 01 2c 03 23 00 40 10")
print(struct.unpack(FMT, raw))
# (1, 1, 3, 1042, 5430, 78, 1, 91, 6, 10, 6, 412, 812, 35, 64, 16)
```

## Gateway → phone (BLE)

The gateway doesn't decode anything. It forwards the 24 bytes and adds what only it knows:

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 24 | packet | bytes | exactly as received |
| 24 | 2 | `rssi` | i16 | dBm |
| 26 | 1 | `snr_q` | i8 | SNR × 4 (0.25 dB steps) |
| 27 | 1 | `gateway_id` | u8 | in case we ever use two |

28 bytes as one BLE notification. The default BLE MTU only fits 20 bytes, so **the app must call `requestMtu` (e.g. 64) after connecting**. Android supports this fine.

The phone adds `received_at` from its own clock. That's the only real timestamp in the system.

### Duplicates

The same packet can arrive twice (or reach two phones). Dedup key: `probe_id + uptime_s + seq`. If `uptime_s` suddenly goes down, the probe rebooted.

## Phone ↔ phone (Nearby Connections)

Phones share already-decoded JSON, since size doesn't matter much there:

```json
{
  "v": 1,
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
  "rssi": -97,
  "snr": 6.5,
  "gateway_id": 1,
  "received_at": "2026-11-24T03:15:00+03:00",
  "from_phone": "omar-a52"
}
```

The simulator can also output this JSON for logs and CSV export.

## Open questions

- How the score is actually computed (weights for sound, vibration, CO₂): Yousef + Elham, after first tests
- `vib_rms` units after calibration
- Is 30 s a good normal interval, or should it be shorter while a team is actively searching?
- Do we need a short "hello" packet at boot so the app shows the probe before its first report?
