# Tabi Voice Engine — own neural speech synthesis

## Product requirement

Tabi must read answers aloud with natural, expressive speech, closer in perceived quality to modern conversational assistants than to the phone's built-in accessibility voice. The primary voice must be created and owned by Tabigat Studio.

Hard constraints:
- No system TTS as the primary voice.
- No external speech-generation API or paid inference endpoint.
- No downloaded pretrained TTS model, pretrained vocoder, or third-party model weights.
- Text and generated audio stay within Tabi-controlled processing.
- Use only speech recordings with documented permission and rights for training and commercial use.
- Do not imitate a celebrity or another identifiable person's voice without explicit authorization.

## Current baseline (not the target)

The current browser voice is a procedural Web Audio formant synthesizer. It builds sound from oscillators, filters, noise, and hand-authored phoneme rules. It is original code and does not call the phone's TTS engine when the own-voice option is selected, but it sounds synthetic/robotic. The optional device voice uses browser speechSynthesis and is a separate fallback. Neither is the requested natural neural TTS.

Do not describe the current formant synthesizer as a trained neural voice.

## Target architecture

1. **Text frontend**
   - Normalize punctuation, numbers, abbreviations, dates, URLs, and mixed-script words.
   - Sentence and phrase segmentation with pause markers.
   - Grapheme-to-phoneme conversion for Russian first; German and English follow after the Russian path is evaluated.
   - Stress and pronunciation lexicon with explicit override support.
2. **Prosody model**
   - Predict phoneme durations, phrase breaks, pitch contour, energy, and speaking style.
   - Preserve question intonation and natural phrase-level rhythm.
3. **Acoustic model**
   - Train a compact text/phoneme-to-mel model from random initialization.
   - No pretrained checkpoints or external inference services.
4. **Vocoder**
   - Train a matching waveform generator from random initialization.
   - Stream short audio chunks to the browser with low latency.
5. **Runtime**
   - Start with a local/offline training and evaluation pipeline.
   - Export a compact inference artifact for a Tabi-controlled runtime.
   - Browser playback uses generated audio buffers; it must not route to speechSynthesis for the primary Tabi voice.
6. **Voice identity**
   - Start with one original, consented speaker voice.
   - Add additional studio voices only with separate recordings and explicit speaker consent.

## Data requirements

The model cannot learn natural speech from code alone. It needs aligned text and clean recordings:
- Recordings must be made specifically for Tabi or licensed with clear commercial training rights.
- Keep a manifest with audio path, transcript, language, speaker consent/license, recording conditions, and split.
- Split train/validation/test by utterance, and keep a held-out speaker/session where appropriate.
- Remove clipping, background music, long silences, and inconsistent microphone conditions.
- Never put private user conversations into the speech dataset by default.

Initial Russian proof-of-concept target: a few hours of clean, consistently recorded, fully consented speech to validate the pipeline. This is only an engineering prototype target, not a promise of ChatGPT-level quality. Natural commercial-grade speech generally requires much more high-quality data, iterative evaluation, and substantial compute.

## Evaluation gates

A model is not ready to replace the current voice until it passes:
- Pronunciation accuracy on a held-out Russian test set, including names, numbers, abbreviations, and punctuation.
- Naturalness and prosody listening tests with blinded human ratings.
- No unintelligible phoneme drops or repeated audio chunks.
- Stable streaming playback on desktop and iPhone-class hardware.
- Measured model size, real-time factor, memory use, and latency.
- Clear separation between generated Tabi voice and any device voice fallback.

## Phased delivery

- **Phase 0 — specification and data governance:** this document, dataset manifest, recording script, consent/license record.
- **Phase 1 — text frontend:** deterministic normalization, phoneme conversion, stress lexicon, unit tests.
- **Phase 2 — train-from-scratch acoustic model:** small Russian-only prototype; no pretrained weights.
- **Phase 3 — own vocoder and streaming playback:** measure latency and quality before UI replacement.
- **Phase 4 — voice quality iteration:** collect consented recordings, run listening evaluations, improve prosody.
- **Phase 5 — multilingual expansion:** German and English only after Russian quality is stable.

## Hardware and cost reality

Open-source training code can be free; compute, storage, and recording time are not automatically free. A Windows PC with an integrated GPU may be useful for text processing and small CPU experiments, but it is not a realistic basis for training a high-quality neural TTS model at useful scale. Begin with a small experiment and measure; do not promise commercial voice quality before the dataset and hardware are known.

## Current status

Specification only. No neural TTS model has been trained, no dataset has been collected, and no new neural voice is ready for users. The current procedural voice remains available until a replacement passes the evaluation gates.
