import tempfile
import unittest
from pathlib import Path

from neural.tokenizer import TabiBPETokenizer


class TokenizerTests(unittest.TestCase):
    def test_round_trip_unicode(self):
        texts = ["Привет, Tabi!", "Guten Tag!", "你好"]
        tokenizer = TabiBPETokenizer.train(texts, vocab_size=300, min_frequency=1)
        for text in texts:
            self.assertEqual(tokenizer.decode(tokenizer.encode(text)), text)

    def test_special_tokens(self):
        tokenizer = TabiBPETokenizer.train(["hello world"], vocab_size=270, min_frequency=1)
        ids = tokenizer.encode("hello", add_special_tokens=True)
        self.assertEqual(ids[0], tokenizer.bos_id)
        self.assertEqual(ids[-1], tokenizer.eos_id)

    def test_save_load(self):
        tokenizer = TabiBPETokenizer.train(["модель Tabi", "свой мозг"], vocab_size=300, min_frequency=1)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tokenizer.json"
            tokenizer.save(path)
            restored = TabiBPETokenizer.load(path)
            sample = "Собственная модель Tabi."
            self.assertEqual(restored.decode(restored.encode(sample)), sample)


if __name__ == "__main__":
    unittest.main()
