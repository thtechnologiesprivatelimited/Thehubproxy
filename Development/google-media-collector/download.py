"""Download helpers: yt-dlp for video pages, plain HTTP for images."""

from __future__ import annotations

import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlparse

import requests

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

IMAGE_EXTS = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg",
    ".tif", ".tiff", ".avif", ".heic", ".ico",
}
MIME_EXTS = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/pjpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    "image/svg+xml": ".svg",
    "image/tiff": ".tif",
    "image/avif": ".avif",
    "image/heic": ".heic",
    "image/x-icon": ".ico",
}

MAX_IMAGE_BYTES = 64 * 1024 * 1024
CHUNK = 64 * 1024


@dataclass
class Outcome:
    ok: bool
    path: Path | None = None
    size: int | None = None
    error: str | None = None


class YtDlpMissing(RuntimeError):
    pass


def ensure_ytdlp() -> list[str]:
    """Return the command prefix used to invoke yt-dlp."""
    binary = shutil.which("yt-dlp")
    if binary:
        return [binary]
    if importlib.util.find_spec("yt_dlp") is not None:
        return [sys.executable, "-m", "yt_dlp"]
    raise YtDlpMissing(
        "yt-dlp was not found. Install it with: pip install -r requirements.txt"
    )


def sanitize_filename(name: str, fallback: str = "download", max_len: int = 110) -> str:
    """Make a string safe to use as a file name on macOS/Linux/Windows."""
    name = unicodedata.normalize("NFKC", name or "")
    name = re.sub(r"[\x00-\x1f\x7f]", "", name)
    name = re.sub(r'[<>:"/\\|?*]', "-", name)
    name = re.sub(r"\s+", "_", name).strip("._-")
    name = re.sub(r"_{2,}", "_", name)
    if len(name) > max_len:
        name = name[:max_len].rstrip("._-")
    return name or fallback


def unique_path(directory: Path, stem: str, ext: str) -> Path:
    candidate = directory / f"{stem}{ext}"
    counter = 2
    while candidate.exists():
        candidate = directory / f"{stem}_{counter}{ext}"
        counter += 1
    return candidate


def human_size(num: int | None) -> str:
    if not num:
        return "unknown size"
    size = float(num)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024 or unit == "TB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


# --------------------------------------------------------------------------- #
# images
# --------------------------------------------------------------------------- #

def download_image(
    result,
    dest_dir: Path,
    session: requests.Session | None = None,
    timeout: int = 30,
) -> Outcome:
    sess = session or requests.Session()
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    if result.source_url and result.source_url != result.url:
        headers["Referer"] = result.source_url

    try:
        resp = sess.get(
            result.url, headers=headers, timeout=timeout, stream=True, allow_redirects=True
        )
        resp.raise_for_status()
    except requests.Timeout:
        return Outcome(False, error=f"timed out after {timeout}s")
    except requests.HTTPError as exc:
        code = exc.response.status_code if exc.response is not None else "?"
        return Outcome(False, error=f"server replied HTTP {code}")
    except requests.RequestException as exc:
        return Outcome(False, error=f"could not fetch: {_brief(exc)}")

    content_type = resp.headers.get("Content-Type", "").split(";")[0].strip().lower()
    url_ext = _ext_from_url(result.url)

    if content_type and not content_type.startswith("image/") and not url_ext:
        resp.close()
        return Outcome(False, error=f"not an image (Content-Type: {content_type})")

    ext = url_ext or MIME_EXTS.get(content_type) or ".jpg"
    stem = sanitize_filename(result.title, fallback=_stem_from_url(result.url))
    target = unique_path(dest_dir, stem, ext)

    tmp_fd, tmp_name = tempfile.mkstemp(dir=str(dest_dir), prefix=".part-")
    written = 0
    try:
        with os.fdopen(tmp_fd, "wb") as handle:
            for chunk in resp.iter_content(chunk_size=CHUNK):
                if not chunk:
                    continue
                written += len(chunk)
                if written > MAX_IMAGE_BYTES:
                    raise ValueError(
                        f"file is larger than {human_size(MAX_IMAGE_BYTES)}"
                    )
                handle.write(chunk)
    except ValueError as exc:
        _unlink(tmp_name)
        return Outcome(False, error=str(exc))
    except requests.RequestException as exc:
        _unlink(tmp_name)
        return Outcome(False, error=f"transfer failed: {_brief(exc)}")
    finally:
        resp.close()

    if written == 0:
        _unlink(tmp_name)
        return Outcome(False, error="the server returned an empty file")

    os.replace(tmp_name, target)
    _apply_umask(target)
    return Outcome(True, path=target, size=written)


# --------------------------------------------------------------------------- #
# videos
# --------------------------------------------------------------------------- #

def download_video(
    result,
    dest_dir: Path,
    ytdlp_cmd: list[str],
    fmt: str | None = None,
    timeout: int = 900,
) -> Outcome:
    """Hand the result page to yt-dlp and let it extract the real media file."""
    outtmpl = str(dest_dir / "%(title).100s-%(extractor_key)s-%(id)s.%(ext)s")
    printed = Path(tempfile.mkstemp(prefix="ytdlp-path-", suffix=".txt")[1])
    started = time.time()

    argv = [
        *ytdlp_cmd,
        "--no-playlist",
        "--no-simulate",
        "--no-color",
        "--quiet",
        "--progress",
        "--restrict-filenames",
        "--retries", "3",
        "--fragment-retries", "3",
        "--socket-timeout", "30",
        "--concurrent-fragments", "4",
        "--output", outtmpl,
        "--print-to-file", "after_move:filepath", str(printed),
    ]
    if fmt:
        argv += ["--format", fmt]
    argv.append(result.url)

    try:
        # stdout (the progress bar) streams to the terminal; stderr is captured
        # so a failure can be summarised in one readable line.
        proc = subprocess.run(argv, stderr=subprocess.PIPE, text=True, timeout=timeout)
    except FileNotFoundError:
        _unlink(printed)
        return Outcome(False, error="yt-dlp is not installed or not on PATH")
    except subprocess.TimeoutExpired:
        _unlink(printed)
        return Outcome(False, error=f"yt-dlp timed out after {timeout}s")

    path = _read_printed_path(printed)
    _unlink(printed)

    if proc.returncode != 0:
        return Outcome(False, error=_summarize_ytdlp_error(proc.stderr))

    if path is None or not path.exists():
        path = _newest_file(dest_dir, started)
    if path is None:
        return Outcome(False, error="yt-dlp finished but produced no file")

    return Outcome(True, path=path, size=path.stat().st_size)


def _read_printed_path(printed: Path) -> Path | None:
    try:
        lines = [ln.strip() for ln in printed.read_text().splitlines() if ln.strip()]
    except OSError:
        return None
    return Path(lines[-1]) if lines else None


def _newest_file(directory: Path, since: float) -> Path | None:
    candidates = [
        p for p in directory.iterdir()
        if p.is_file() and not p.name.startswith(".") and p.stat().st_mtime >= since - 2
    ]
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


def _summarize_ytdlp_error(stderr: str | None) -> str:
    lines = [ln.strip() for ln in (stderr or "").splitlines() if ln.strip()]
    errors = [ln for ln in lines if ln.upper().startswith("ERROR")]
    raw = (errors or lines or ["yt-dlp exited with an error"])[-1]
    raw = re.sub(r"^ERROR:\s*", "", raw, flags=re.IGNORECASE)
    raw = re.sub(r"^\[[^\]]+\]\s*", "", raw)
    raw = re.sub(r"\s+", " ", raw).strip()

    lowered = raw.lower()
    if "unsupported url" in lowered:
        return "yt-dlp has no extractor for this page (no downloadable video found)"
    if "requested format" in lowered:
        return "no matching format on this page (try a different --format)"
    if "sign in" in lowered or "cookies" in lowered:
        return "the site wants a login or cookies for this video"
    return raw[:220]


def _ext_from_url(url: str) -> str | None:
    path = unquote(urlparse(url).path)
    ext = os.path.splitext(path)[1].lower()
    if ext == ".jpe":
        ext = ".jpg"
    return ext if ext in IMAGE_EXTS else None


def _stem_from_url(url: str) -> str:
    path = unquote(urlparse(url).path)
    stem = os.path.splitext(os.path.basename(path))[0]
    return sanitize_filename(stem, fallback="image", max_len=60) or "image"


def _brief(exc: Exception) -> str:
    return re.sub(r"\s+", " ", str(exc))[:160] or exc.__class__.__name__


def _apply_umask(path: Path) -> None:
    """mkstemp creates 0600 files; give downloads normal permissions."""
    try:
        umask = os.umask(0)
        os.umask(umask)
        os.chmod(path, 0o666 & ~umask)
    except OSError:
        pass


def _unlink(path: Path | str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass
