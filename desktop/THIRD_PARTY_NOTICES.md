# Third-party notices

## Fonts: Space Grotesk, IBM Plex Sans, JetBrains Mono
Bundled in `src/renderer/fonts/` so that the app never loads them from the internet. Unmodified files from the
`@fontsource-variable` packages, version 6.0.2. License: SIL Open Font License 1.1 (full texts next to the files).

# Experimental features

## sherpa-onnx (sherpa-onnx-node)
Used by the experimental on-device Parakeet speech recognition (flag `experimentalParakeet`, off by default).
License: Apache-2.0. https://github.com/k2-fsa/sherpa-onnx

## NVIDIA Parakeet TDT 0.6B v3 (model)
Downloaded on demand by the user, not bundled. Converted to ONNX for sherpa-onnx.
Copyright NVIDIA Corporation. License: CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/).
Source: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3
