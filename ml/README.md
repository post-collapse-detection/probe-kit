# ml

Sound model for the probe.

- 1 s windows, log-mel spectrograms
- small CNN, 6 classes: silence, tapping, voice, falling debris, machinery, siren/background
- trained with TensorFlow/Keras, quantized to INT8, run with TFLite Micro

Datasets (ESC-50, UrbanSound8K, Common Voice) are not stored in git. They live in the team Drive folder `probe-kit data/datasets/`. To fill it, run `notebooks/get_datasets.ipynb` once in Colab.

In Colab, mount Drive and read from `/content/drive/MyDrive/probe-kit data/datasets/` (teammates: add a shortcut to the shared folder in your My Drive first).
