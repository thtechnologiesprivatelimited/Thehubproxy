#!/usr/bin/env python3
"""collect.py - search Google for videos or images and download them locally.

Search runs through the official Google Custom Search JSON API. Video results
are ordinary web pages, so the actual media file is extracted by handing the
page to yt-dlp; images are fetched straight over HTTP.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    import requests
    from dotenv import find_dotenv, load_dotenv
except ModuleNotFoundError as exc:  # pragma: no cover - startup guard
    sys.exit(
        f"Missing dependency '{exc.name}'.\n"
        "Install everything with:  pip install -r requirements.txt"
    )

from download import (
    Outcome,
    YtDlpMissing,
    download_image,
    download_video,
    ensure_ytdlp,
    human_size,
)
from gsearch import ConfigError, QuotaError, SearchError, search

HERE = Path(__file__).resolve().parent

EPILOG = """\
examples:
  python collect.py "himalayan trek timelapse" --type video --limit 10
  python collect.py "vintage film camera" --type image --limit 20
  python collect.py "solar eclipse 2027" -t video -n 5 --select 1,3 --yes
  python collect.py "keynote highlights" -t video --site youtube.com --dry-run
"""


# --------------------------------------------------------------------------- #
# terminal helpers
# --------------------------------------------------------------------------- #

class C:
    on = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None

    @classmethod
    def _wrap(cls, code: str, text: str) -> str:
        return f"\033[{code}m{text}\033[0m" if cls.on else text

    @classmethod
    def bold(cls, t): return cls._wrap("1", t)
    @classmethod
    def dim(cls, t): return cls._wrap("2", t)
    @classmethod
    def green(cls, t): return cls._wrap("32", t)
    @classmethod
    def yellow(cls, t): return cls._wrap("33", t)
    @classmethod
    def red(cls, t): return cls._wrap("31", t)
    @classmethod
    def cyan(cls, t): return cls._wrap("36", t)


def info(msg: str) -> None:
    print(msg)


def warn(msg: str) -> None:
    print(f"{C.yellow('warning:')} {msg}", file=sys.stderr)


def fail(msg: str, code: int = 1) -> None:
    print(f"{C.red('error:')} {msg}", file=sys.stderr)
    raise SystemExit(code)


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="collect.py",
        description=__doc__,
        epilog=EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("query", help="what to search for")
    parser.add_argument(
        "--type", "-t", choices=("video", "image"), default="video",
        help="video searches the web index and downloads with yt-dlp; "
             "image searches the CSE image index (default: video)",
    )
    parser.add_argument(
        "--limit", "-n", type=int, default=10,
        help="how many results to fetch, 1-100 (default: 10)",
    )
    parser.add_argument(
        "--output", "-o", default="downloads",
        help="root download directory (default: downloads)",
    )
    parser.add_argument(
        "--select", "-s",
        help="skip the prompt and use this selection, e.g. '1,3,5-7' or 'all'",
    )
    parser.add_argument(
        "--yes", "-y", action="store_true",
        help="download every result without prompting",
    )
    parser.add_argument(
        "--dry-run", action="store_true",
        help="list the results and exit without downloading",
    )
    parser.add_argument(
        "--site", help="restrict results to one domain, e.g. youtube.com",
    )
    parser.add_argument(
        "--safe", choices=("off", "active"), default="off",
        help="Google SafeSearch setting (default: off)",
    )
    parser.add_argument(
        "--format", "-f", dest="fmt",
        help="yt-dlp format selector for videos, e.g. 'bv*[height<=1080]+ba/b'",
    )
    parser.add_argument(
        "--timeout", type=int, default=900,
        help="per-video yt-dlp timeout in seconds (default: 900)",
    )
    return parser


def load_credentials() -> tuple[str, str]:
    load_dotenv(find_dotenv(usecwd=True))
    load_dotenv(HERE / ".env")  # never overrides values already set

    api_key = (os.getenv("GOOGLE_API_KEY") or "").strip()
    cse_id = (os.getenv("GOOGLE_CSE_ID") or "").strip()

    missing = [
        name for name, value in (("GOOGLE_API_KEY", api_key), ("GOOGLE_CSE_ID", cse_id))
        if not value
    ]
    if missing:
        fail(
            f"{' and '.join(missing)} not set.\n"
            "  Copy .env.example to .env and fill in your credentials "
            "(see README.md for how to get them)."
        )
    return api_key, cse_id


# --------------------------------------------------------------------------- #
# results + selection
# --------------------------------------------------------------------------- #

def render_results(results: list, query: str, kind: str) -> None:
    width = max(48, min(shutil.get_terminal_size(fallback=(100, 24)).columns, 120))
    pad = len(str(len(results)))

    print()
    print(C.bold(f'{len(results)} {kind} result(s) for "{query}"'))
    print(C.dim("-" * min(width, 78)))
    for index, result in enumerate(results, start=1):
        number = C.cyan(f"{index:>{pad}}.")
        title = _truncate(result.title, width - pad - 3)
        print(f"{number} {C.bold(title)}")
        meta = result.meta_line()
        if meta:
            print(f"{' ' * (pad + 2)}{C.dim(meta)}")
        print(f"{' ' * (pad + 2)}{C.dim(_truncate(result.source_url, width - pad - 3))}")
    print(C.dim("-" * min(width, 78)))


def parse_selection(raw: str, count: int) -> list[int]:
    """Turn '1,3,5-7' or 'all' into a list of 1-based indexes."""
    text = (raw or "").strip().lower()
    if not text:
        return []
    if text in {"all", "a", "*"}:
        return list(range(1, count + 1))

    picked: list[int] = []
    for chunk in re.split(r"[,\s]+", text):
        if not chunk:
            continue
        span = re.fullmatch(r"(\d+)\s*-\s*(\d+)", chunk)
        if span:
            low, high = int(span.group(1)), int(span.group(2))
            if low > high:
                low, high = high, low
            wanted = range(low, high + 1)
        elif chunk.isdigit():
            wanted = [int(chunk)]
        else:
            raise ValueError(f"could not read {chunk!r}")
        for number in wanted:
            if not 1 <= number <= count:
                raise ValueError(f"{number} is outside the range 1-{count}")
            if number not in picked:
                picked.append(number)
    return picked


def prompt_selection(count: int) -> list[int]:
    hint = C.dim("(numbers like 1,3,5-7 - 'all' - blank to cancel)")
    while True:
        try:
            raw = input(f"Download which of the {count}? {hint} ")
        except EOFError:
            print()
            return []
        if not raw.strip():
            return []
        try:
            return parse_selection(raw, count)
        except ValueError as exc:
            warn(str(exc))


# --------------------------------------------------------------------------- #
# metadata
# --------------------------------------------------------------------------- #

def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def batch_id() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def record_batch(meta_path: Path, batch: dict) -> None:
    """Append this batch to the metadata.json sitting next to the files."""
    data: dict = {"batches": []}
    if meta_path.exists():
        try:
            loaded = json.loads(meta_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("batches"), list):
                data = loaded
            else:
                raise ValueError("unexpected shape")
        except (ValueError, OSError):
            backup = meta_path.with_suffix(f".broken-{batch_id()}.json")
            try:
                meta_path.rename(backup)
                warn(f"existing metadata.json was unreadable, moved to {backup.name}")
            except OSError:
                warn("existing metadata.json was unreadable and will be replaced")

    data["batches"].append(batch)
    tmp = meta_path.with_suffix(".json.tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(meta_path)
    except OSError as exc:
        warn(f"could not write {meta_path}: {exc}")


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.limit < 1:
        fail("--limit must be at least 1")
    if args.limit > 100:
        warn("the Custom Search API caps a query at 100 results; using 100")
        args.limit = 100

    api_key, cse_id = load_credentials()

    ytdlp_cmd: list[str] = []
    if args.type == "video" and not args.dry_run:
        try:
            ytdlp_cmd = ensure_ytdlp()
        except YtDlpMissing as exc:
            fail(str(exc))

    session = requests.Session()
    info(C.dim(f'Searching Google ({args.type}) for "{args.query}" ...'))
    try:
        results = search(
            query=args.query,
            kind=args.type,
            limit=args.limit,
            api_key=api_key,
            cse_id=cse_id,
            safe=args.safe,
            site=args.site,
            session=session,
        )
    except QuotaError as exc:
        fail(str(exc), code=2)
    except ConfigError as exc:
        fail(str(exc), code=3)
    except SearchError as exc:
        fail(str(exc), code=4)

    if not results:
        info(
            "No results. Try a broader query, or check that the search engine is "
            'set to search the entire web (and that "Image search" is on for '
            "--type image)."
        )
        return 1

    render_results(results, args.query, args.type)

    if args.dry_run:
        info(C.dim("--dry-run: nothing downloaded."))
        return 0

    if args.yes:
        chosen = list(range(1, len(results) + 1))
    elif args.select:
        try:
            chosen = parse_selection(args.select, len(results))
        except ValueError as exc:
            fail(f"--select: {exc}")
    else:
        chosen = prompt_selection(len(results))

    if not chosen:
        info("Nothing selected. Bye.")
        return 0

    dest_dir = Path(args.output).expanduser() / ("videos" if args.type == "video" else "images")
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        fail(f"could not create {dest_dir}: {exc}")

    batch = {
        "batch_id": batch_id(),
        "query": args.query,
        "type": args.type,
        "started_at": utc_now(),
        "items": [],
    }

    succeeded, failed = 0, 0
    print()
    for position, number in enumerate(chosen, start=1):
        result = results[number - 1]
        header = f"[{position}/{len(chosen)}] {_truncate(result.title, 70)}"
        print(C.bold(header))
        print(C.dim(f"        {_truncate(result.source_url, 76)}"))

        try:
            if args.type == "video":
                outcome = download_video(
                    result, dest_dir, ytdlp_cmd, fmt=args.fmt, timeout=args.timeout
                )
            else:
                outcome = download_image(result, dest_dir, session=session)
        except KeyboardInterrupt:
            raise
        except Exception as exc:  # never let one bad result kill the batch
            outcome = Outcome(False, error=f"unexpected failure: {exc}")

        entry = {
            "result_index": number,
            "title": result.title,
            "source_url": result.source_url,
            "media_url": result.url if args.type == "image" else None,
            "downloaded_at": utc_now(),
            "status": "ok" if outcome.ok else "failed",
            "file": None,
            "size_bytes": outcome.size,
            "error": outcome.error,
        }

        if outcome.ok and outcome.path is not None:
            succeeded += 1
            entry["file"] = str(outcome.path)
            print(
                f"        {C.green('saved')} {outcome.path.name} "
                f"{C.dim('(' + human_size(outcome.size) + ')')}"
            )
        else:
            failed += 1
            print(f"        {C.yellow('skipped')} {outcome.error}")

        batch["items"].append(entry)
        print()

    batch["finished_at"] = utc_now()
    batch["succeeded"] = succeeded
    batch["failed"] = failed
    meta_path = dest_dir / "metadata.json"
    record_batch(meta_path, batch)

    summary = f"{succeeded} downloaded, {failed} skipped -> {dest_dir}"
    info(C.bold(C.green(summary) if succeeded else C.yellow(summary)))
    info(C.dim(f"metadata: {meta_path}"))
    return 0 if succeeded else 1


def _truncate(text: str, width: int) -> str:
    text = " ".join((text or "").split())
    if width < 8 or len(text) <= width:
        return text
    return text[: width - 1] + "…"


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\nInterrupted.", file=sys.stderr)
        raise SystemExit(130)
