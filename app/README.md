# app

Flutter app, Android only.

- connects to the gateway over BLE (flutter_blue_plus)
- stores everything on the phone (sqflite/drift)
- shares alerts with nearby phones over Nearby Connections, no internet
- offline map (flutter_map)

Decodes the messages described in `docs/message-format.md`.
