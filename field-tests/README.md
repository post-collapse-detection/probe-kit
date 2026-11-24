# field-tests

LoRa range tests through the test rubble pile, plus notes on the pile itself.

- `logs/`: one CSV per setup (rubble thickness, probe position, distance, SF). Columns: `seq, received, rssi, snr, time`
- `analysis/`: script that computes delivery rate, mean RSSI and SNR, and makes the graphs for the report
- `pile.md`: how the test pile is built (materials, thickness, photos link)

Each setup sends 500 packets. Target: at least 90% delivery with the antenna above the surface.

The test firmware lives in `firmware/range-test/`. These results are also used to tune the radio loss in the simulator.
