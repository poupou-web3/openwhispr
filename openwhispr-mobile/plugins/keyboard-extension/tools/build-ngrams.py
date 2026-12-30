#!/usr/bin/env python3
"""Build compact 3-gram and 4-gram backoff tables from dev-split corpora only.

Output format (TSV, UTF-8):
  <order>\t<context words separated by spaces>\t<top1,top2,top3>
Where <order> is 3 (2 context words) or 4 (3 context words).
Strictly uses sentences.<lang>.dev.txt (zero overlap with *.test.txt).
"""

from collections import Counter, defaultdict
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent.parent
BENCH_DIR = PLUGIN_DIR / "tests" / "benchmarks"
OUT_DIR = PLUGIN_DIR / "ios" / "Resources"


def tokenize(line: str) -> list[str]:
    words: list[str] = []
    cur: list[str] = []
    for ch in line:
        if ch.isalpha():
            cur.append(ch.lower())
        elif cur:
            words.append("".join(cur))
            cur = []
    if cur:
        words.append("".join(cur))
    return words


def build_for_language(lang: str, min_count: int = 2, max_per_order: int = 25000) -> Path:
    src = BENCH_DIR / f"sentences.{lang}.dev.txt"
    c3: dict[str, Counter[str]] = defaultdict(Counter)
    c4: dict[str, Counter[str]] = defaultdict(Counter)

    for raw in src.read_text(encoding="utf-8").splitlines():
        words = tokenize(raw)
        if len(words) < 3:
            continue
        for i in range(2, len(words)):
            c3[f"{words[i-2]} {words[i-1]}"][words[i]] += 1
            if i >= 3:
                c4[f"{words[i-3]} {words[i-2]} {words[i-1]}"][words[i]] += 1

    lines: list[str] = []
    for order, table in ((4, c4), (3, c3)):
        ranked_ctx = []
        for ctx, counts in table.items():
            best = [
                (w, n)
                for w, n in counts.items()
                if n >= min_count
            ]
            if not best:
                continue
            best.sort(key=lambda pair: (-pair[1], pair[0]))
            total_hits = sum(n for _, n in best[:3])
            ranked_ctx.append((total_hits, ctx, [w for w, _ in best[:3]]))
        ranked_ctx.sort(key=lambda item: (-item[0], item[1]))
        for _, ctx, words in ranked_ctx[:max_per_order]:
            lines.append(f"{order}\t{ctx}\t{','.join(words)}")

    out = OUT_DIR / f"ngrams-{lang}.tsv"
    out.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    print(f"Wrote {out.name}: {len(lines)} entries ({out.stat().st_size} bytes)")
    return out


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for lang in ("en", "fr", "es"):
        build_for_language(lang)


if __name__ == "__main__":
    main()
