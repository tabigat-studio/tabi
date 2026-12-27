"""Small byte-level BPE tokenizer written for Tabi; no pretrained vocabulary."""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path


class TabiBPETokenizer:
    def __init__(self, merges=None):
        self.merges = list(merges or [])
        self.token_bytes = [bytes([i]) for i in range(256)]
        self.ranks = {}
        for pair in self.merges:
            left, right = pair
            token_id = len(self.token_bytes)
            self.token_bytes.append(self.token_bytes[left] + self.token_bytes[right])
            self.ranks[(left, right)] = token_id
        self.bos_id = len(self.token_bytes)
        self.eos_id = self.bos_id + 1
        self.vocab_size = self.eos_id + 1

    @staticmethod
    def _apply_merge(sequence, pair, new_id):
        out = []
        i = 0
        while i < len(sequence):
            if i + 1 < len(sequence) and (sequence[i], sequence[i + 1]) == pair:
                out.append(new_id)
                i += 2
            else:
                out.append(sequence[i])
                i += 1
        return out

    @classmethod
    def train(cls, texts, vocab_size=2048, min_frequency=2):
        if vocab_size < 258:
            raise ValueError("vocab_size must be at least 258")
        sequences = [list(text.encode("utf-8")) for text in texts if text]
        merges = []
        while 256 + len(merges) < vocab_size:
            counts = Counter()
            for sequence in sequences:
                counts.update(zip(sequence, sequence[1:]))
            if not counts:
                break
            pair, frequency = counts.most_common(1)[0]
            if frequency < min_frequency:
                break
            new_id = 256 + len(merges)
            sequences = [cls._apply_merge(seq, pair, new_id) for seq in sequences]
            merges.append(pair)
        return cls(merges)

    def encode(self, text, add_special_tokens=False):
        sequence = list(str(text).encode("utf-8"))
        while len(sequence) > 1:
            candidates = [
                (self.ranks[(sequence[i], sequence[i + 1])], i)
                for i in range(len(sequence) - 1)
                if (sequence[i], sequence[i + 1]) in self.ranks
            ]
            if not candidates:
                break
            new_id, index = min(candidates)
            sequence = sequence[:index] + [new_id] + sequence[index + 2:]
        if add_special_tokens:
            return [self.bos_id, *sequence, self.eos_id]
        return sequence

    def decode(self, token_ids):
        chunks = []
        for token_id in token_ids:
            token_id = int(token_id)
            if token_id in (self.bos_id, self.eos_id):
                continue
            if 0 <= token_id < len(self.token_bytes):
                chunks.append(self.token_bytes[token_id])
        return b"".join(chunks).decode("utf-8", errors="replace")

    def save(self, path):
        payload = {"format": "tabi-byte-bpe-v1", "merges": self.merges}
        Path(path).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    @classmethod
    def load(cls, path):
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        if payload.get("format") != "tabi-byte-bpe-v1":
            raise ValueError("Unsupported Tabi tokenizer format")
        return cls(payload["merges"])
