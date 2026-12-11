"""words.json の点検と、前の版との違いの表示。

使い方:
  python tools/check_words.py words.json                 # 点検だけ
  python tools/check_words.py new.json --old words.json   # 点検＋違いの表示

問題があれば終了コード 1。
"""
import argparse
import json
import re
import sys

REQUIRED = ["word", "meaning", "frequency", "lookups", "examples"]
EX_REQUIRED = ["en", "ja", "blank"]
MIN_EXAMPLES = 3


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def check(data):
    errors, warnings = [], []
    if not isinstance(data, list):
        return ["一番外側が [ ] の並びになっていない"], warnings
    seen = set()
    for i, w in enumerate(data, 1):
        name = w.get("word", f"(#{i})") if isinstance(w, dict) else f"(#{i})"
        if not isinstance(w, dict):
            errors.append(f"{name}: 形が {{ }} になっていない")
            continue
        for k in REQUIRED:
            if k not in w or w[k] in ("", None):
                errors.append(f"{name}: 「{k}」がない")
        key = str(w.get("word", "")).strip().lower()
        if key in seen:
            errors.append(f"{name}: 同じ単語が2回ある")
        seen.add(key)
        if "lookups" in w and not isinstance(w["lookups"], int):
            errors.append(f"{name}: lookups が整数でない")
        exs = w.get("examples") or []
        if len(exs) < MIN_EXAMPLES:
            warnings.append(f"{name}: 例文が {len(exs)} 文（{MIN_EXAMPLES} 文の約束）")
        for j, ex in enumerate(exs, 1):
            for k in EX_REQUIRED:
                if not ex.get(k):
                    errors.append(f"{name} 例文{j}: 「{k}」がない")
            en, blank = ex.get("en", ""), ex.get("blank", "")
            if en and blank:
                # アプリ（app.js の findWord）と同じく、単語の区切りで・大文字小文字を区別せずに探す
                if not re.search(r"\b" + re.escape(blank.strip()) + r"\b", en, re.IGNORECASE):
                    errors.append(f"{name} 例文{j}: blank「{blank}」が例文の中にない")
    return errors, warnings


def diff(old, new):
    o = {w["word"]: w for w in old}
    n = {w["word"]: w for w in new}
    added = [k for k in n if k not in o]
    removed = [k for k in o if k not in n]
    lookups = [(k, o[k].get("lookups"), n[k].get("lookups")) for k in n if k in o and o[k].get("lookups") != n[k].get("lookups")]
    changed = [k for k in n if k in o and (o[k].get("meaning") != n[k].get("meaning") or o[k].get("examples") != n[k].get("examples"))]
    return added, removed, lookups, changed


def main():
    p = argparse.ArgumentParser()
    p.add_argument("file")
    p.add_argument("--old")
    a = p.parse_args()
    new = load(a.file)
    errors, warnings = check(new)
    print(f"単語数: {len(new) if isinstance(new, list) else '?'}")
    for e in errors:
        print("  ✗ " + e)
    for w in warnings:
        print("  △ " + w)
    if not errors and not warnings:
        print("  問題なし")
    if a.old and isinstance(new, list):
        added, removed, lookups, changed = diff(load(a.old), new)
        print(f"増えた単語 ({len(added)}): " + ", ".join(added))
        print(f"消えた単語 ({len(removed)}): " + ", ".join(removed))
        print(f"検索回数が変わった ({len(lookups)}): " + ", ".join(f"{k} {x}→{y}" for k, x, y in lookups))
        print(f"意味・例文が変わった ({len(changed)}): " + ", ".join(changed))
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
