# google-media-collector

A small CLI that searches Google for videos or images on a keyword, shows you
the hits, and downloads the ones you pick.

- Search runs on the **official Google Custom Search JSON API** — Google's
  result pages are never scraped.
- Videos come down through **yt-dlp**, so the page can live on YouTube, Vimeo,
  Dailymotion, a news site, almost anywhere, and you still get the media file.
- Images are fetched directly over HTTP.

```
downloads/
├── videos/
│   ├── Some_Video_Title-Youtube-dQw4w9WgXcQ.mp4
│   └── metadata.json
└── images/
    ├── Some_Image_Title.jpg
    └── metadata.json
```

---

## 1. Install

Python 3.9 or newer.

```bash
cd google-media-collector
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

`yt-dlp` arrives with the requirements file. On macOS you also want **ffmpeg**
so yt-dlp can merge separate video and audio streams into one file:

```bash
brew install ffmpeg
```

Without ffmpeg you still get a video, just capped at whatever pre-merged
format the site offers.

## 2. Create a Programmable Search Engine (the `cx` value)

1. Go to <https://programmablesearchengine.google.com/controlpanel/create>.
2. Name it anything (e.g. `media-collector`).
3. Under **What to search?** pick **Search the entire web**. If the create page
   only offers "Search specific sites", make it with any site (say
   `example.com`), then open the engine → **Setup → Basics** and switch
   **Search the entire web** on, and delete the placeholder site.
4. Create it, then open **Setup → Basics** and copy the **Search engine ID**.
   That is your `GOOGLE_CSE_ID` — a short string like `a1b2c3d4e5f6g7h8i`.

## 3. Turn on image search (required for `--type image`)

In the same control panel: **Setup → Basics → Image search → ON**.

If this is off, `--type image` returns an HTTP 400 from Google. The tool tells
you so instead of dumping a traceback, but the fix is here.

While you're there, **Safe Search** is also a toggle; the CLI's `--safe active`
flag can force it on per query.

## 4. Get an API key

1. Open <https://console.cloud.google.com/> and create (or pick) a project.
2. **APIs & Services → Library** → search **Custom Search API** → **Enable**.
3. **APIs & Services → Credentials → Create credentials → API key**.
4. Copy the key — that's `GOOGLE_API_KEY`.

Optional but sensible: restrict the key (**Edit API key → API restrictions →
Custom Search API**). Do **not** add an HTTP-referrer restriction — this is a
CLI, not a browser, and the referrer check would reject every request.

**Quota:** the free tier is **100 queries per day**, resetting at midnight
Pacific. Beyond that it is paid ($5 per 1000 queries, 10k/day ceiling). Note
that one query = one API call, and asking for more than 10 results costs one
call per 10, so `--limit 50` burns 5 of your 100.

## 5. Add your credentials

```bash
cp .env.example .env
```

Then edit `.env`:

```
GOOGLE_API_KEY=AIza...
GOOGLE_CSE_ID=a1b2c3d4e5f6g7h8i
```

`.env` is gitignored.

## 6. Run it

```bash
python collect.py "himalayan trek timelapse" --type video --limit 10
```

You get a numbered list first, and nothing is downloaded until you choose:

```
10 video result(s) for "himalayan trek timelapse"
------------------------------------------------------------
 1. Everest Base Camp Trek - 4K Timelapse
    www.youtube.com  4m13s  has thumbnail
    https://www.youtube.com/watch?v=XXXXXXXXXXX
 2. Annapurna Circuit in Motion
    vimeo.com
    https://vimeo.com/XXXXXXXXX
...
------------------------------------------------------------
Download which of the 10? (numbers like 1,3,5-7 - 'all' - blank to cancel)
```

Answer with `1,3,5-7`, or `all`, or press Enter to walk away.

### Options

| Flag | Meaning |
| --- | --- |
| `--type, -t {video,image}` | video = web search + yt-dlp, image = CSE image index (default `video`) |
| `--limit, -n N` | results to fetch, 1–100 (default 10) |
| `--output, -o DIR` | download root (default `downloads`) |
| `--select, -s "1,3,5-7"` | skip the prompt, use this selection |
| `--yes, -y` | download every result, no prompt |
| `--dry-run` | list results and stop |
| `--site DOMAIN` | restrict to one domain, e.g. `--site youtube.com` |
| `--safe {off,active}` | Google SafeSearch (default `off`) |
| `--format, -f SPEC` | yt-dlp format selector, e.g. `'bv*[height<=1080]+ba/b'` |
| `--timeout N` | per-video yt-dlp timeout in seconds (default 900) |

### More examples

```bash
# 20 images, grab a few
python collect.py "vintage film camera" -t image -n 20

# fully unattended
python collect.py "solar eclipse 2027" -t video -n 5 --select 1,3 --yes

# see what a query returns before spending a download
python collect.py "keynote highlights" -t video --site youtube.com --dry-run

# cap video quality at 1080p
python collect.py "drone reel" -t video -f 'bv*[height<=1080]+ba/b'
```

## metadata.json

Every run appends a batch record to the `metadata.json` sitting next to the
files it saved:

```json
{
  "batches": [
    {
      "batch_id": "20260826T101530Z",
      "query": "himalayan trek timelapse",
      "type": "video",
      "started_at": "2026-08-26T10:15:30Z",
      "finished_at": "2026-08-26T10:17:02Z",
      "succeeded": 2,
      "failed": 1,
      "items": [
        {
          "result_index": 1,
          "title": "Everest Base Camp Trek - 4K Timelapse",
          "source_url": "https://www.youtube.com/watch?v=XXXXXXXXXXX",
          "media_url": null,
          "downloaded_at": "2026-08-26T10:16:11Z",
          "status": "ok",
          "file": "downloads/videos/Everest_Base_Camp_Trek-Youtube-XXXXXXXXXXX.mp4",
          "size_bytes": 41231882,
          "error": null
        }
      ]
    }
  ]
}
```

Failed items are recorded too, with `status: "failed"` and the reason — so a
batch is auditable, not just the parts that worked.

## When things go wrong

Nothing crashes the run. A bad result is skipped with a one-line reason and the
batch continues.

| Message | What it means |
| --- | --- |
| `Google says the search quota is used up` | 100 free queries/day spent; resets midnight Pacific (exit code 2) |
| `Google rejected the credentials` | bad/disabled key, Custom Search API not enabled, or a referrer restriction on the key (exit code 3) |
| `Google rejected the request` | usually a wrong `GOOGLE_CSE_ID`, or image search is off in the CSE panel (exit code 4) |
| `yt-dlp has no extractor for this page` | the result was an ordinary article with no downloadable video |
| `the site wants a login or cookies` | gated content; yt-dlp would need a cookie jar |
| `server replied HTTP 403/404` | hotlink-protected or dead image URL |
| `not an image (Content-Type: text/html)` | the "image" URL served a page instead |
| `NotOpenSSLWarning ... LibreSSL 2.8.3` | harmless urllib3 notice from macOS's system Python 3.9; silence it with `export PYTHONWARNINGS=ignore`, or use a newer Python |

Exit code is `0` when at least one file lands, `1` when none do.

## Files

| File | Role |
| --- | --- |
| `collect.py` | CLI, result rendering, selection, batch loop, metadata |
| `gsearch.py` | Custom Search API client and result model |
| `download.py` | yt-dlp subprocess wrapper, image fetcher, filename hygiene |

## A note on responsible use

Downloading is bounded by what each site's terms and the content's licence
allow. This tool makes fetching easy; deciding what you're allowed to fetch,
keep, and republish is still on you.
