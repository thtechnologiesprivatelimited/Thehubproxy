import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type { Channel, ChannelArticle } from '../../../lib/apiTypes'
import { formatINR } from '../../../lib/format'

/**
 * The per-channel article view: every item listed on this channel with the
 * channel's own article code, agreed price and quality spec. It is the inverse
 * of the item detail's channel list — the sheet a channel manager audits.
 */
export default function ChannelArticlesPage() {
  const { id } = useParams<{ id: string }>()

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channel = channelsQuery.data?.channels.find((c) => c.id === id)

  const articlesQuery = useQuery({
    queryKey: ['channels', id, 'articles'],
    queryFn: () => api<{ articles: ChannelArticle[] }>(`/api/v1/channels/${id}/articles`),
    enabled: id !== undefined,
  })
  const articles = articlesQuery.data?.articles ?? []
  const priced = articles.filter((a) => a.channelPrice != null).length
  const quarantined = articles.filter((a) => a.status === 'quarantined').length

  return (
    <>
      <Link className="back-link" to={`/channels/${id}`}>
        ← {channel?.name ?? 'Channel'} · stores
      </Link>

      <div className="title-row">
        <h2 className="page-title">{channel?.name ?? 'Channel'} · articles</h2>
        {channel && <span className="chip">{channel.code}</span>}
      </div>

      <p className="helper-text">
        Every code this channel is known to use — mapped items with their article code, agreed
        price and quality spec, plus codes still waiting in quarantine.{' '}
        {articles.length} code{articles.length === 1 ? '' : 's'}
        {articles.length > 0 ? `, ${priced} priced` : ''}
        {quarantined > 0 ? `, ${quarantined} quarantined` : ''}.
      </p>

      {articlesQuery.error instanceof Error && (
        <div className="alert-error">{articlesQuery.error.message}</div>
      )}

      {articlesQuery.isPending && <p className="muted">Loading…</p>}
      {!articlesQuery.isPending && articles.length === 0 && (
        <div className="placeholder">
          <h2>No articles on this channel</h2>
          <p>
            Items get linked to a channel when its order file is imported, or from the item&rsquo;s
            channels tab.
          </p>
        </div>
      )}

      {articles.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Article code</th>
                <th>Item</th>
                <th className="num">Channel price</th>
                <th>Quality spec</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {articles.map((a) => (
                <tr key={a.id}>
                  <td style={{ fontFamily: 'monospace' }}>{a.channelCode || '—'}</td>
                  <td>
                    {a.itemId ? (
                      <>
                        <Link to={`/items/${a.itemId}`}>{a.nameEn}</Link>
                        {a.nameHi && <span className="muted"> · {a.nameHi}</span>}
                        <span className="muted"> · {a.baseUom}</span>
                      </>
                    ) : (
                      // Quarantined: no item yet. Show the raw text from the file
                      // so the code is identifiable, and point at the resolver.
                      <span className="muted">
                        {a.nameEn || 'Unmapped code'} · <Link to="/orders/quarantine">resolve →</Link>
                      </span>
                    )}
                  </td>
                  <td className="num">
                    {a.channelPrice != null ? formatINR(a.channelPrice) : '—'}
                  </td>
                  <td className="muted">{a.qualitySpec || '—'}</td>
                  <td>
                    {a.status === 'active' ? (
                      <span className="pill pill-green">Active</span>
                    ) : a.status === 'quarantined' ? (
                      <span className="pill pill-red">Quarantined</span>
                    ) : (
                      <span className="pill pill-amber">{a.status}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
