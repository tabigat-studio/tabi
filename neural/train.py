"""Train a small Tabi language model from random initialization on licensed local text."""
from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

import torch

from model import TabiConfig, TabiTransformer
from tokenizer import TabiBPETokenizer


def read_corpus(path: Path):
    files = sorted(path.rglob("*.txt"))
    texts = []
    for file in files:
        text = file.read_text(encoding="utf-8", errors="replace").strip()
        if text:
            texts.extend(line.strip() for line in text.splitlines() if line.strip())
    if not texts:
        raise SystemExit(f"No non-empty .txt training files found in {path}")
    return texts


def sample_batch(data, batch_size, block_size, device):
    if len(data) <= block_size + 1:
        raise ValueError("Training corpus is too small for the selected block_size")
    starts = torch.randint(max(1, len(data) - block_size), (batch_size,))
    x = torch.stack([data[i:i + block_size] for i in starts.tolist()])
    y = torch.stack([data[i + 1:i + block_size + 1] for i in starts.tolist()])
    return x.to(device), y.to(device)


def main():
    parser = argparse.ArgumentParser(description="Train Tabi Transformer from scratch")
    parser.add_argument("--data", type=Path, default=Path("neural/data"))
    parser.add_argument("--out", type=Path, default=Path("neural/runs/first-experiment"))
    parser.add_argument("--steps", type=int, default=2000)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--block-size", type=int, default=128)
    parser.add_argument("--vocab-size", type=int, default=1024)
    parser.add_argument("--dim", type=int, default=128)
    parser.add_argument("--layers", type=int, default=4)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--learning-rate", type=float, default=3e-4)
    parser.add_argument("--eval-interval", type=int, default=100)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--device", default="auto")
    args = parser.parse_args()

    if args.steps < 1 or args.batch_size < 1:
        raise SystemExit("--steps and --batch-size must be positive")
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = "cuda" if args.device == "auto" and torch.cuda.is_available() else args.device
    if device == "auto":
        device = "cpu"
    if device.startswith("cuda") and not torch.cuda.is_available():
        raise SystemExit("CUDA requested but unavailable")

    texts = read_corpus(args.data)
    args.out.mkdir(parents=True, exist_ok=True)
    tokenizer = TabiBPETokenizer.train(texts, vocab_size=args.vocab_size)
    tokenizer_path = args.out / "tokenizer.json"
    tokenizer.save(tokenizer_path)
    token_ids = []
    for text in texts:
        token_ids.extend(tokenizer.encode(text))
        token_ids.append(tokenizer.eos_id)
    data = torch.tensor(token_ids, dtype=torch.long)
    if len(data) <= args.block_size + 1:
        raise SystemExit("Tokenized corpus is too small; add more licensed text or reduce --block-size")

    minimum_split = args.block_size + 1
    if len(data) < 2 * minimum_split:
        raise SystemExit("Corpus must contain at least two full blocks for train and validation")
    split_at = min(max(int(len(data) * 0.95), minimum_split), len(data) - minimum_split)
    train_data, val_data = data[:split_at], data[split_at:]
    config = TabiConfig(
        vocab_size=tokenizer.vocab_size,
        block_size=args.block_size,
        n_embd=args.dim,
        n_layer=args.layers,
        n_head=args.heads,
    )
    model = TabiTransformer(config).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate)
    args.out.joinpath("config.json").write_text(json.dumps(config.to_dict(), indent=2), encoding="utf-8")

    for step in range(1, args.steps + 1):
        model.train()
        x, y = sample_batch(train_data, args.batch_size, args.block_size, device)
        _, loss = model(x, y)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()

        if step == 1 or step % args.eval_interval == 0 or step == args.steps:
            model.eval()
            with torch.no_grad():
                vx, vy = sample_batch(val_data, min(args.batch_size, 4), args.block_size, device)
                _, val_loss = model(vx, vy)
            print(f"step={step} train_loss={loss.item():.4f} val_loss={val_loss.item():.4f}")
            torch.save({
                "config": config.to_dict(),
                "model_state": model.state_dict(),
                "step": step,
                "train_loss": float(loss.item()),
                "validation_loss": float(val_loss.item()),
                "seed": args.seed,
            }, args.out / "checkpoint.pt")

    print(f"Training experiment saved to {args.out}")
    print("This is an experimental small model, not a ChatGPT/Claude-equivalent system.")


if __name__ == "__main__":
    main()
