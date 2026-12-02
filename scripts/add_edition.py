#!/usr/bin/env python3
"""Validate edition files and rebuild editions/index.json.

Usage:
  python3 scripts/add_edition.py                 # validate all editions, rebuild manifest
  python3 scripts/add_edition.py path/to/new.json  # copy a new edition in first, then do the above
  python3 scripts/add_edition.py --check         # validate only; fail if index.json is out of date (used in CI)

The site reads editions/index.json to list editions, so never edit that file
by hand: it is regenerated from the edition files every time this runs.
Exits non-zero (and changes nothing) if any edition fails validation.
"""
import datetime
import json
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
EDITIONS = ROOT / "editions"
MANIFEST = EDITIONS / "index.json"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TAG_TYPES = {"frontier", "practice", "enterprise", "security", "policy", "economics", "analytics"}
REQUIRED = ["date", "number", "title", "subtitle", "intro", "items", "reflection", "questions", "colophon"]
GENERIC_PATHS = {"", "/", "/news", "/news/", "/blog", "/blog/", "/newsroom", "/newsroom/"}

# --- Content-safety checks -------------------------------------------------
# The site renders every field as plain text, so markup cannot run. These checks
# catch the next layer: text or links planted by a web page the writer read
# (prompt injection) or obvious mistakes that should never go public.

# Invisible or direction-changing characters can hide text from a human reader.
HIDDEN_CHARS = re.compile(r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤⁦-⁩﻿]")
# Markup or script fragments have no place in edition text.
MARKUP = re.compile(r"<\s*/?\s*(script|iframe|img|a|style|object|embed|form|svg)\b|javascript:|data:text/html|on\w+\s*=", re.I)
# Phrases typical of instructions aimed at an AI rather than a reader.
INJECTION = re.compile(
    r"ignore (all |any )?(previous|prior|above) (instructions|prompts)|disregard (the )?(previous|above)|"
    r"system prompt|you are (now )?(an? )?(ai|assistant|language model)|as an ai (language )?model|"
    r"<\|.*?\|>|\[/?inst\]",
    re.I,
)
# Link shorteners and raw IP hosts hide where a link really goes.
SHORTENERS = {"bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "rebrand.ly", "cutt.ly", "shorturl.at", "rb.gy"}
IP_HOST = re.compile(r"^\d{1,3}(\.\d{1,3}){3}(:\d+)?$")
# Bare URLs or email addresses inside running text (links belong in sources).
INLINE_LINK = re.compile(r"https?://|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+\b", re.I)
MAX_FIELD_CHARS = 2500


def iter_text(ed):
    """Yield (label, text) for every reader-visible text field."""
    for key in ("title", "subtitle", "intro", "colophon"):
        yield key, ed.get(key) or ""
    for i, it in enumerate(ed.get("items") or [], 1):
        for key in ("tag", "title", "news", "why", "caveat"):
            yield f"item {i} {key}", it.get(key) or ""
        for s in it.get("sources") or []:
            yield f"item {i} source label", s.get("label") or ""
        c = it.get("chart") if isinstance(it.get("chart"), dict) else {}
        for key in ("title", "unit", "note"):
            yield f"item {i} chart {key}", c.get(key) or ""
        for b in c.get("bars") or []:
            yield f"item {i} chart bar", (b.get("label") or "") if isinstance(b, dict) else b
    refl = ed.get("reflection") or {}
    yield "reflection title", refl.get("title") or ""
    for j, p in enumerate(refl.get("paragraphs") or [], 1):
        yield f"reflection paragraph {j}", p
    for t in refl.get("takeaways") or []:
        yield "takeaway", f"{t.get('label') or ''} {t.get('text') or ''}"
    for q in ed.get("questions") or []:
        yield "question", f"{q.get('label') or ''} {q.get('text') or ''}"
    # Optional fields added in format v2 (Dec 2026); older editions simply lack them.
    for t in ed.get("tldr") or []:
        yield "tldr", t
    stat = ed.get("stat") if isinstance(ed.get("stat"), dict) else {}
    yield "stat value", stat.get("value") or ""
    yield "stat text", stat.get("text") or ""
    term = ed.get("term") if isinstance(ed.get("term"), dict) else {}
    yield "term word", term.get("word") or ""
    yield "term text", term.get("text") or ""
    tt = ed.get("tryThis") if isinstance(ed.get("tryThis"), dict) else {}
    yield "tryThis title", tt.get("title") or ""
    for step in tt.get("steps") or []:
        yield "tryThis step", step


def check_text(ed, name, errors):
    for label, text in iter_text(ed):
        if not isinstance(text, str):
            errors.append(f"{name} {label}: must be text")
            continue
        where = f"{name} {label}"
        if HIDDEN_CHARS.search(text):
            errors.append(f"{where}: contains hidden or control characters")
        if MARKUP.search(text):
            errors.append(f"{where}: contains markup or script-like text")
        if INJECTION.search(text):
            errors.append(f"{where}: contains text that reads like instructions to an AI")
        if INLINE_LINK.search(text):
            errors.append(f"{where}: contains a link or email address in the text (links belong in sources)")
        if len(text) > MAX_FIELD_CHARS:
            errors.append(f"{where}: unusually long ({len(text)} characters)")


def check_url(url, where, errors):
    try:
        p = urlparse(url)
    except ValueError:
        errors.append(f"{where}: unparsable URL {url!r}")
        return
    host = (p.hostname or "").lower()
    if p.scheme != "https" or not p.netloc:
        errors.append(f"{where}: URL must be https with a host: {url!r}")
    elif p.username or p.password or "@" in p.netloc:
        errors.append(f"{where}: URL contains login details: {url!r}")
    elif host in SHORTENERS or IP_HOST.match(p.netloc):
        errors.append(f"{where}: URL hides its destination (shortener or raw IP): {url!r}")
    elif HIDDEN_CHARS.search(url) or host.startswith("xn--") or ".xn--" in host:
        errors.append(f"{where}: URL contains hidden or look-alike characters: {url!r}")
    elif p.path in GENERIC_PATHS and not p.query:
        errors.append(f"{where}: URL looks like a homepage or index, not a specific article: {url!r}")


def validate(path):
    errors = []
    try:
        ed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        return None, [f"{path.name}: not valid JSON ({e})"]
    if not isinstance(ed, dict):
        return None, [f"{path.name}: top level must be an object"]

    for key in REQUIRED:
        if key not in ed:
            errors.append(f"{path.name}: missing field {key!r}")
    date = ed.get("date", "")
    if not DATE_RE.match(str(date)):
        errors.append(f"{path.name}: date must be YYYY-MM-DD")
    elif path.stem != date:
        errors.append(f"{path.name}: file name must equal the date ({date}.json)")
    else:
        if datetime.date.fromisoformat(date) > datetime.date.today() + datetime.timedelta(days=1):
            errors.append(f"{path.name}: date is in the future")
    if not isinstance(ed.get("number"), int) or ed.get("number", 0) < 1:
        errors.append(f"{path.name}: number must be a positive integer")

    items = ed.get("items") or []
    if not (4 <= len(items) <= 7):
        errors.append(f"{path.name}: expected 4-7 items, found {len(items)}")
    for i, it in enumerate(items, 1):
        where = f"{path.name} item {i}"
        for key in ("tag", "tagType", "title", "news", "why", "sources"):
            if not it.get(key):
                errors.append(f"{where}: missing {key!r}")
        if it.get("tagType") and it["tagType"] not in TAG_TYPES:
            errors.append(f"{where}: unknown tagType {it['tagType']!r}")
        srcs = it.get("sources") or []
        if not (1 <= len(srcs) <= 3):
            errors.append(f"{where}: needs 1-3 sources, found {len(srcs)}")
        for s in srcs:
            if not s.get("label"):
                errors.append(f"{where}: source without label")
            check_url(s.get("url", ""), where, errors)
    check_v2(ed, path.name, errors)
    check_text(ed, path.name, errors)
    return ed, errors


def check_v2(ed, name, errors):
    """Shape checks for the optional format-v2 fields."""
    def is_obj(key):
        v = ed.get(key)
        if v is not None and not isinstance(v, dict):
            errors.append(f"{name}: {key} must be an object")
            return False
        return v is not None
    if "tldr" in ed:
        t = ed["tldr"]
        if not isinstance(t, list) or not (2 <= len(t) <= 4):
            errors.append(f"{name}: tldr must be a list of 2-4 lines")
    if is_obj("stat"):
        if not ed["stat"].get("value") or not ed["stat"].get("text"):
            errors.append(f"{name}: stat needs value and text")
        elif len(str(ed["stat"]["value"])) > 12:
            errors.append(f"{name}: stat value must be 12 characters or fewer")
    if is_obj("term") and (not ed["term"].get("word") or not ed["term"].get("text")):
        errors.append(f"{name}: term needs word and text")
    if is_obj("tryThis"):
        steps = ed["tryThis"].get("steps")
        if not ed["tryThis"].get("title") or not isinstance(steps, list) or not (2 <= len(steps) <= 4):
            errors.append(f"{name}: tryThis needs a title and 2-4 steps")
    for i, it in enumerate(ed.get("items") or [], 1):
        c = it.get("chart")
        if c is None:
            continue
        bars = c.get("bars") if isinstance(c, dict) else None
        if not isinstance(bars, list) or not (2 <= len(bars) <= 6):
            errors.append(f"{name} item {i}: chart needs 2-6 bars")
            continue
        for b in bars:
            v = b.get("value") if isinstance(b, dict) else None
            if not isinstance(b, dict) or not b.get("label") or isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0:
                errors.append(f"{name} item {i}: each chart bar needs a label and a number of 0 or more")


def main(argv):
    check_only = "--check" in argv
    argv = [a for a in argv if a != "--check"]
    if len(argv) > 1:
        src = Path(argv[1])
        ed, errs = validate(src)
        if errs:
            print("\n".join(errs))
            return 1
        dest = EDITIONS / f"{ed['date']}.json"
        if dest.exists() and dest.resolve() != src.resolve():
            print(f"{dest.name} already exists; refusing to overwrite")
            return 1
        if dest.resolve() != src.resolve():
            shutil.copyfile(src, dest)

    entries, all_errors, numbers = [], [], {}
    for path in sorted(EDITIONS.glob("????-??-??.json")):
        ed, errs = validate(path)
        all_errors += errs
        if ed is None:
            continue
        n = ed.get("number")
        if n in numbers:
            all_errors.append(f"{path.name}: number {n} also used by {numbers[n]}")
        numbers[n] = path.name
        entries.append({"date": ed.get("date"), "number": n, "title": ed.get("title", "")})

    if all_errors:
        print("\n".join(all_errors))
        return 1
    entries.sort(key=lambda e: e["date"], reverse=True)
    manifest = json.dumps(entries, indent=2, ensure_ascii=False) + "\n"
    if check_only:
        current = MANIFEST.read_text(encoding="utf-8") if MANIFEST.exists() else ""
        if current != manifest:
            print("editions/index.json is out of date: run python3 scripts/add_edition.py and commit the result")
            return 1
        print(f"OK: {len(entries)} editions valid, manifest up to date")
        return 0
    MANIFEST.write_text(manifest, encoding="utf-8")
    print(f"OK: {len(entries)} editions, manifest rebuilt")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
