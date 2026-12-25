import { useEffect, useRef, useState } from 'react'
import { fetchMediaObjectUrl } from '../lib/api'

/**
 * A button that opens an authenticated media asset (grading video or packing
 * evidence photo/video) in a modal. The bytes need the Bearer token, so they're
 * fetched as a blob and shown from an object URL — see fetchMediaObjectUrl.
 */
export function MediaViewer({
  mediaId,
  kind,
  label,
  path,
}: {
  mediaId: string
  /** media_assets.kind, e.g. "wastage_video" | "photo". Defaults to video. */
  kind?: string | null
  label?: string
  /** Overrides the default /media/{id} route; used by Admin-only evidence. */
  path?: string
}) {
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const urlRef = useRef<string | null>(null)

  const isVideo = kind ? kind.includes('video') : true

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchMediaObjectUrl(mediaId, undefined, path)
      .then((u) => {
        if (cancelled) {
          URL.revokeObjectURL(u)
          return
        }
        urlRef.current = u
        setUrl(u)
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load media')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current)
        urlRef.current = null
      }
      setUrl(null)
    }
  }, [open, mediaId, path])

  useEffect(() => {
    if (!open) return
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onEsc)
    return () => document.removeEventListener('keydown', onEsc)
  }, [open])

  return (
    <>
      <button
        type="button"
        className="btn-secondary"
        style={{ padding: '3px 10px', fontSize: 12 }}
        onClick={() => setOpen(true)}
      >
        {label ?? (isVideo ? '▶ Video' : 'Photo')}
      </button>
      {open && (
        <div className="media-overlay" role="dialog" aria-modal="true" onClick={() => setOpen(false)}>
          <div className="media-modal" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="media-close"
              onClick={() => setOpen(false)}
              aria-label="Close"
            >
              ×
            </button>
            {loading && <p className="muted" style={{ padding: 32 }}>Loading…</p>}
            {error && <div className="alert-error" style={{ margin: 16 }}>{error}</div>}
            {url && !error ? (
              isVideo ? (
                <video src={url} controls autoPlay className="media-el" />
              ) : (
                <img src={url} alt="evidence" className="media-el" />
              )
            ) : null}
          </div>
        </div>
      )}
    </>
  )
}
