# ml

Sound model for the probe.

- 1 s windows, log-mel spectrograms
- small CNN, 6 classes: silence, tapping, voice, falling debris, machinery, siren/background
- trained with TensorFlow/Keras, quantized to INT8, run with TFLite Micro

Datasets (ESC-50, UrbanSound8K, Common Voice) are not stored here. There will be a download script, and our own recordings live in the shared Drive folder.
