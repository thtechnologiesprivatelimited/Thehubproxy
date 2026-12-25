"""Google Custom Search JSON API client.

Only the official API is used here. Google's HTML result pages are never
scraped, which keeps the tool inside Google's terms of service.

Docs: https://developers.google.com/custom-search/v1/using_rest
"""

from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Any

import requests

ENDPOINT = "https://www.googleapis.com/customsearch/v1"
PER_PAGE = 10      # hard API limit per request
MAX_RESULTS = 100  # hard API limit (start=91 + num=10)

# Google reports failures two ways: the classic errors[].reason ("keyInvalid")
# and the newer details[].reason ("API_KEY_INVALID"). Both are collected.
_QUOTA_REASONS = {
    "dailylimitexceeded",
    "userratelimitexceeded",
    "ratelimitexceeded",
    "quotaexceeded",
    "rate_limit_exceeded",
    "resource_exhausted",
}
_KEY_REASONS = {
    "keyinvalid",
    "keyexpired",
    "api_key_invalid",
    "api_key_service_blocked",
}
_RESTRICTION_REASONS = {
    "iprefererblocked",
    "api_key_http_referrer_blocked",
    "api_key_ip_address_blocked",
    "api_key_android_app_blocked",
    "api_key_ios_app_blocked",
}
_DISABLED_REASONS = {
    "accessnotconfigured",
    "service_disabled",
}


class SearchError(RuntimeError):
    """Any failure while talking to the Custom Search API."""


class QuotaError(SearchError):
    """The API key ran out of queries (free tier is 100 searches/day)."""


class ConfigError(SearchError):
    """The key or the search engine id is wrong, disabled, or misconfigured."""


@dataclass
class Result:
    kind: str                      # "image" or "video"
    title: str
    url: str                       # what we download / hand to yt-dlp
    source_url: str                # the page the result lives on
    display_link: str = ""
    snippet: str = ""
    thumbnail: str | None = None
    width: int | None = None
    height: int | None = None
    byte_size: int | None = None
    mime: str | None = None
    duration: str | None = None

    def meta_line(self) -> str:
        """Compact one-line description shown under the title."""
        bits: list[str] = []
        if self.display_link:
            bits.append(self.display_link)
        if self.width and self.height:
            bits.append(f"{self.width}x{self.height}")
        if self.mime:
            bits.append(self.mime.replace("image/", ""))
        if self.byte_size:
            bits.append(_short_size(self.byte_size))
        if self.duration:
            bits.append(self.duration)
        if self.kind == "video" and self.thumbnail:
            bits.append("has thumbnail")
        return "  ".join(bits)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def search(
    query: str,
    kind: str,
    limit: int,
    api_key: str,
    cse_id: str,
    safe: str = "off",
    site: str | None = None,
    session: requests.Session | None = None,
) -> list[Result]:
    """Return up to `limit` results for `query`.

    kind="image" uses the CSE image index (searchType=image).
    kind="video" uses the normal web index; the pages it returns are what
    yt-dlp later extracts the actual media file from.
    """
    if kind not in ("image", "video"):
        raise ValueError(f"unknown search type: {kind}")

    limit = max(1, min(limit, MAX_RESULTS))
    sess = session or requests.Session()
    results: list[Result] = []
    start = 1

    while len(results) < limit and start <= MAX_RESULTS - PER_PAGE + 1:
        params: dict[str, Any] = {
            "key": api_key,
            "cx": cse_id,
            "q": query,
            "num": min(PER_PAGE, limit - len(results)),
            "start": start,
            "safe": safe,
        }
        if kind == "image":
            params["searchType"] = "image"
        if site:
            params["siteSearch"] = site
            params["siteSearchFilter"] = "i"

        try:
            resp = sess.get(ENDPOINT, params=params, timeout=30)
        except requests.Timeout:
            raise SearchError("the Custom Search API timed out after 30s") from None
        except requests.RequestException as exc:
            raise SearchError(f"could not reach the Custom Search API: {exc}") from None

        _raise_for_api_error(resp)

        try:
            payload = resp.json()
        except ValueError:
            raise SearchError("the API returned a response that was not JSON") from None

        items = payload.get("items") or []
        for item in items:
            parsed = _parse_image(item) if kind == "image" else _parse_web(item)
            if parsed is not None:
                results.append(parsed)

        if len(items) < params["num"]:
            break  # Google has nothing more for this query
        start += len(items)

    return results[:limit]


def _raise_for_api_error(resp: requests.Response) -> None:
    if resp.ok:
        return

    message, reasons = "", set()
    try:
        error = resp.json().get("error", {})
        message = (error.get("message") or "").strip()
        for entry in (error.get("errors") or []) + (error.get("details") or []):
            if isinstance(entry, dict) and entry.get("reason"):
                reasons.add(str(entry["reason"]).lower())
    except ValueError:
        message = (resp.text or "").strip()[:200]

    label = message or f"HTTP {resp.status_code}"
    lowered = message.lower()

    if resp.status_code == 429 or reasons & _QUOTA_REASONS:
        raise QuotaError(
            f"Google says the search quota is used up ({label}). The free "
            "Custom Search tier allows 100 queries per day and resets at "
            "midnight Pacific time."
        )
    if reasons & _DISABLED_REASONS or any(
        phrase in lowered
        for phrase in ("has not been used", "does not have the access", "does not have access")
    ):
        raise ConfigError(
            f"The Custom Search API is not enabled for this key's project "
            f"({label}). Enable it in Google Cloud Console under "
            "APIs & Services -> Library -> Custom Search API."
        )
    if reasons & _RESTRICTION_REASONS:
        raise ConfigError(
            f"The API key has a referrer/IP/app restriction that blocks this "
            f"CLI ({label}). Remove the restriction, or restrict the key by "
            "API instead."
        )
    if reasons & _KEY_REASONS or "api key" in lowered:
        raise ConfigError(
            f"Google rejected the API key ({label}). Check GOOGLE_API_KEY in "
            "your .env and that the key belongs to a project with the Custom "
            "Search API enabled."
        )
    if resp.status_code in (401, 403):
        raise ConfigError(f"Google refused the request ({label}).")
    if resp.status_code == 400:
        raise ConfigError(
            f"Google rejected the request ({label}). This usually means "
            "GOOGLE_CSE_ID is wrong, or - for --type image - that image search "
            "is switched off in the search engine control panel."
        )
    if resp.status_code >= 500:
        raise SearchError(f"Google had a server-side error ({label}); try again shortly")
    raise SearchError(f"Custom Search API error: {label}")


def _parse_image(item: dict[str, Any]) -> Result | None:
    link = item.get("link")
    if not link:
        return None
    image = item.get("image") or {}
    return Result(
        kind="image",
        title=_clean(item.get("title")) or "untitled",
        url=link,
        source_url=image.get("contextLink") or link,
        display_link=item.get("displayLink", ""),
        snippet=_clean(item.get("snippet")),
        thumbnail=image.get("thumbnailLink"),
        width=_int(image.get("width")),
        height=_int(image.get("height")),
        byte_size=_int(image.get("byteSize")),
        mime=item.get("mime") or item.get("fileFormat"),
    )


def _parse_web(item: dict[str, Any]) -> Result | None:
    link = item.get("link")
    if not link:
        return None
    pagemap = item.get("pagemap") or {}
    thumb = _first(pagemap, "cse_thumbnail", "src") or _first(pagemap, "cse_image", "src")
    video = (pagemap.get("videoobject") or [{}])[0]
    if not thumb:
        thumb = video.get("thumbnailurl")
    return Result(
        kind="video",
        title=_clean(item.get("title")) or "untitled",
        url=link,
        source_url=link,
        display_link=item.get("displayLink", ""),
        snippet=_clean(item.get("snippet")),
        thumbnail=thumb,
        duration=_pretty_duration(video.get("duration")),
    )


def _first(pagemap: dict[str, Any], key: str, field: str) -> str | None:
    entries = pagemap.get(key) or []
    if entries and isinstance(entries[0], dict):
        return entries[0].get(field)
    return None


def _pretty_duration(raw: str | None) -> str | None:
    """Turn an ISO-8601 duration like PT4M13S into 4m13s."""
    if not raw or not isinstance(raw, str) or not raw.startswith("PT"):
        return None
    out = raw[2:].lower()
    return out if any(c.isdigit() for c in out) else None


def _clean(text: str | None) -> str:
    return " ".join((text or "").split())


def _int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _short_size(num: int) -> str:
    size = float(num)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f}{unit}" if unit == "B" else f"{size:.1f}{unit}"
        size /= 1024
    return f"{size:.1f}GB"
