# firmware

ESP32-S3 code for the probe and the gateway. Both run on the Heltec WiFi LoRa 32 V4.3.

Plan is two PlatformIO projects:

- `probe/`: reads the mic, geophone and SCD41, runs the model, sends a report over LoRa
- `gateway/`: receives LoRa, shows status on the OLED, forwards to the phone over BLE
- `range-test/`: simple sender and receiver for the LoRa tests in `field-tests/`

Things to remember for the V4:

- Heltec board package 3.0.0 or newer
- turn on OPI PSRAM
- enable the radio front-end in code (V4.3: GPIO5)
- keep TX power inside the BTK limit for 869.40–869.65 MHz
