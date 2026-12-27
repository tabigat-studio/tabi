# Tabi Neural Core — from-scratch research scaffold

This directory contains an original, small decoder-only Transformer and byte-level BPE tokenizer. All model weights are initialized randomly. It does not load a pretrained model, call an external inference API, or use third-party model weights.

## Current status

- Original tokenizer implementation: present.
- Original decoder-only Transformer: present.
- CPU/GPU training loop: present.
- Training dataset: not yet supplied.
- Model checkpoints: none.
- Quality: not evaluated; no trained assistant exists yet.
- Production inference service: not implemented.

This is an educational/research baseline. It is not comparable to ChatGPT or Claude. Reaching that level requires a vastly larger curated corpus, model, compute budget, training and post-training pipeline, and systematic evaluations.

## Run a small experiment

Python 3.10+ and PyTorch are required.

```bash
python -m venv .venv
# Windows PowerShell:
.venv\\Scripts\\Activate.ps1
pip install -r neural/requirements.txt
# Add rights-cleared UTF-8 .txt files under neural/data/
python neural/train.py --data neural/data --steps 200 --dim 128 --layers 4 --heads 4 --block-size 128
```

For a first CPU run, reduce the batch size and model dimensions. A CPU experiment validates code, not commercial-quality capability.

## Data governance

See [data/README.md](data/README.md). Every training corpus must have documented training and commercial-use rights. Do not silently train on private chats or unlicensed books.

## Cloudflare role

The Cloudflare D1 database `tabi-neural-core-dev` (EU jurisdiction) stores metadata: corpus manifests, speaker consent records, utterance references, training-run metadata, model versions, tokenizer versions, and evaluation results. It does not store large audio files or model weights and does not perform GPU training.

The deployed Tabi Worker cannot train a Transformer inside a normal request. A separate compute runtime and artifact storage are required. Cloudflare Containers access is not currently enabled on this account, and R2 is not activated. Do not claim cloud training is available until those prerequisites are resolved.

## Next engineering gates

1. Collect and approve a small rights-cleared Russian text corpus.
2. Run tokenizer tests and a tiny CPU smoke-training run.
3. Build a repeatable train/validation/test manifest and evaluation suite.
4. Choose a lawful compute backend and artifact storage.
5. Train a compact model from random initialization, then evaluate before increasing size.
