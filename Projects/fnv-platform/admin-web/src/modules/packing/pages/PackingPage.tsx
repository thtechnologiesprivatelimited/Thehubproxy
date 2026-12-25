import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '../../../lib/api'
import { useAuth } from '../../../lib/auth'
import { PackerRota } from '../components/PackerRota'
import { SupervisorCategories } from '../components/SupervisorCategories'

/** An item still in the pool, handed to no packer — the board's Unassigned row. */
interface BoardOrphan {
  lineId: string
  itemName: string
  category: string
  baseUom: string
  targetQty: string
  storeCode: string | null
  channelName: string | null
  hasSupervisor: boolean
}
import type {
  Channel,
  ChannelStore,
  Item,
  PackingBoardWorker,
  PackingWorker,
  StockRow,
  WorkOrder,
} from '../../../lib/apiTypes'
import { formatDateTime, formatQty } from '../../../lib/format'
import { useDateFilter } from '../../../lib/dateFilter'
import type { PackingEvidenceResponse } from '../../../lib/apiTypes'
import { MediaViewer } from '../../../components/MediaViewer'

/** Board + work orders refresh cadence while the page is mounted. */
const REFRESH_MS = 30_000

/** A work-order line being assembled in the "New work order" panel. */
interface DraftLine {
  itemId: string
  label: string
  uom: string
  grade: 'A' | 'B'
  targetQty: string
  packCount: string
  channelId: string
  channelName: string | null
  storeId: string
  storeCode: string | null
}

/** POST /work-orders line payload. */
interface CreateLine {
  itemId: string
  grade: 'A' | 'B'
  targetQty: string
  packCount?: number
  channelId?: string
  storeId?: string
}

function groupByRole(workers: PackingWorker[]): [string, PackingWorker[]][] {
  const map = new Map<string, PackingWorker[]>()
  for (const w of workers) {
    const list = map.get(w.role)
    if (list) list.push(w)
    else map.set(w.role, [w])
  }
  return [...map.entries()]
}

function WorkerOptions({ workers, exclude }: { workers: PackingWorker[]; exclude?: string }) {
  return (
    <>
      {groupByRole(workers.filter((w) => w.id !== exclude)).map(([role, group]) => (
        <optgroup key={role} label={role.charAt(0).toUpperCase() + role.slice(1) + 's'}>
          {group.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  )
}

// Statuses must match the backend enums in migrations/0005_packing.sql —
// work_orders: assigned | in_progress | done | cancelled.
function WoStatusPill({ status }: { status: string }) {
  if (status === 'done') return <span className="pill pill-green">Completed</span>
  if (status === 'in_progress') return <span className="pill pill-amber">In progress</span>
  if (status === 'cancelled') return <span className="pill pill-red">Cancelled</span>
  return <span className="pill pill-brand">Open</span>
}

// work_order_lines: assigned | in_progress | packed | labeled | segregated |
// cancelled. "At risk" is NOT a status — it is the idle-time flag the board
// computes per line, so it arrives separately.
function LineStatusPill({ status, atRisk }: { status: string; atRisk?: boolean }) {
  if (status === 'segregated') return <span className="pill pill-green">Segregated</span>
  if (status === 'labeled') return <span className="pill pill-green">Labeled</span>
  if (status === 'packed') return <span className="pill pill-green">Packed</span>
  if (status === 'cancelled') return <span className="pill pill-red">Cancelled</span>
  if (atRisk) return <span className="pill pill-amber">At risk</span>
  if (status === 'in_progress') return <span className="pill pill-amber">In progress</span>
  return <span className="pill pill-brand">Open</span>
}

/** Thin progress bar for the board's packed-vs-target column. */
function ProgressBar({ packed, target }: { packed: string; target: string }) {
  const t = Number(target)
  const pct = t > 0 ? Math.min((Number(packed) / t) * 100, 100) : 0
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: 88,
        height: 4,
        borderRadius: 999,
        background: 'var(--border)',
        overflow: 'hidden',
        verticalAlign: 'middle',
        marginLeft: 8,
      }}
    >
      <span
        style={{
          display: 'block',
          width: `${pct}%`,
          height: '100%',
          background: 'var(--brand-primary)',
        }}
      />
    </span>
  )
}

/** Debounced item search for the line builder (same pattern as B1/B2). */
function ItemSearch({ onPick }: { onPick: (item: Item) => void }) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])

  const itemsQuery = useQuery({
    queryKey: ['items', q, ''],
    queryFn: () => api<{ items: Item[] }>(`/api/v1/items?q=${encodeURIComponent(q)}`),
    enabled: q.length > 0,
  })
  const results = (itemsQuery.data?.items ?? []).slice(0, 8)

  return (
    <div>
      <input
        className="input"
        type="search"
        placeholder="Search items by name, code or alias"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        style={{ width: 280, marginBottom: 8 }}
        aria-label="Search items for the work order"
      />
      {q.length > 0 && itemsQuery.isPending && (
        <p className="muted" style={{ margin: 0 }}>Searching…</p>
      )}
      {q.length > 0 && !itemsQuery.isPending && results.length === 0 && (
        <p className="muted" style={{ margin: 0 }}>No items match this search.</p>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {results.map((it) => (
          <button key={it.id} type="button" className="btn-secondary" onClick={() => onPick(it)}>
            {it.nameEn}
            {it.nameHi ? ` · ${it.nameHi}` : ''} <span className="muted">({it.productCode})</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** Graded-stock helper strip shown once an item is picked. */
function StockStrip({ item, stock }: { item: Item; stock: StockRow | undefined }) {
  if (!stock) {
    return <p className="helper-text">No graded stock recorded for this item yet.</p>
  }
  return (
    <p style={{ margin: '6px 0 0' }}>
      <span className="muted" style={{ fontSize: 12 }}>Graded stock: </span>
      <span className="chip">A · {formatQty(stock.byGrade.A ?? 0)} {item.baseUom}</span>
      <span className="chip">B · {formatQty(stock.byGrade.B ?? 0)} {item.baseUom}</span>
    </p>
  )
}

const EMPTY_BUILDER = {
  grade: 'A' as 'A' | 'B',
  targetQty: '',
  packCount: '',
  channelId: '',
  storeId: '',
}

export default function PackingPage() {
  const queryClient = useQueryClient()

  const { dayParam: date } = useDateFilter()
  const [showForm, setShowForm] = useState(false)

  // New work order panel state.
  const [workerId, setWorkerId] = useState('')
  const [draftLines, setDraftLines] = useState<DraftLine[]>([])
  const [picked, setPicked] = useState<Item | null>(null)
  const [builder, setBuilder] = useState(EMPTY_BUILDER)
  const [createNote, setCreateNote] = useState<string | null>(null)

  // Reassign state.
  const [reassignFor, setReassignFor] = useState<string | null>(null)
  const [reassignTo, setReassignTo] = useState('')
  const [reassignNote, setReassignNote] = useState<string | null>(null)

  // Switching the global date dismisses any open create/reassign notes from the
  // previous day (previously cleared by the per-page date input's onChange).
  useEffect(() => {
    setCreateNote(null)
    setReassignNote(null)
    setReassignFor(null)
  }, [date])

  const boardQuery = useQuery({
    queryKey: ['packing-board', date],
    queryFn: () =>
      api<{ workers: PackingBoardWorker[]; unassigned: BoardOrphan[]; bases: string[] }>(
        `/api/v1/packing/board?date=${date}`,
      ),
    refetchInterval: REFRESH_MS,
  })
  const board = boardQuery.data?.workers ?? []
  // A worker's target sums across the items allotted to them, so it only has a
  // unit when the whole day shares one. Mixed days get the neutral "units" —
  // the same rule the dashboard applies to its pipeline totals.
  const boardBases = boardQuery.data?.bases ?? []
  const boardUnit = boardBases.length === 1 ? boardBases[0] : 'units'
  const unassigned = boardQuery.data?.unassigned ?? []

  const workOrdersQuery = useQuery({
    queryKey: ['work-orders', date],
    queryFn: () => api<{ workOrders: WorkOrder[] }>(`/api/v1/work-orders?date=${date}`),
    refetchInterval: REFRESH_MS,
  })
  const workOrders = workOrdersQuery.data?.workOrders ?? []

  // Filter the board to one marketplace. A work order can carry lines for more
  // than one channel, so this filters LINES and then drops any order left with
  // none — hiding a whole order because one of its lines is for Flipkart would
  // hide the Blinkit work sitting next to it.
  const [channel, setChannel] = useState<string | null>(null)
  const boardChannels = [
    ...new Set(
      workOrders.flatMap((wo) => wo.lines.map((l) => l.channelName).filter((c): c is string => !!c)),
    ),
  ].sort((a, b) => a.localeCompare(b))
  const visibleOrders =
    channel === null
      ? workOrders
      : workOrders
          .map((wo) => ({ ...wo, lines: wo.lines.filter((l) => l.channelName === channel) }))
          .filter((wo) => wo.lines.length > 0)

  // Packing runs that came up short or produced waste, with the packer's photo/
  // video evidence for review.
  const evidenceQuery = useQuery({
    queryKey: ['packing-evidence', date],
    queryFn: () => api<PackingEvidenceResponse>(`/api/v1/packing/evidence?date=${date}`),
  })
  const evidence = evidenceQuery.data?.records ?? []

  const workersQuery = useQuery({
    queryKey: ['packing-workers'],
    queryFn: () => api<{ workers: PackingWorker[] }>('/api/v1/packing/workers'),
  })
  const workers = workersQuery.data?.workers ?? []

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
    enabled: showForm,
  })
  const channels = channelsQuery.data?.channels ?? []

  const storesQuery = useQuery({
    queryKey: ['channel-stores', builder.channelId],
    queryFn: () =>
      api<{ stores: ChannelStore[] }>(`/api/v1/channels/${builder.channelId}/stores`),
    enabled: builder.channelId !== '',
  })
  const channelStores = storesQuery.data?.stores ?? []

  const stockQuery = useQuery({
    queryKey: ['stock-current'],
    queryFn: () => api<{ stock: StockRow[] }>('/api/v1/stock/current'),
    enabled: showForm,
  })
  const stockByItem = new Map((stockQuery.data?.stock ?? []).map((s) => [s.itemId, s]))

  const [generateResult, setGenerateResult] = useState<{
    created: number
    workOrders: number
    skipped: { item: string; reason: string }[]
  } | null>(null)

  const createWo = useMutation({
    mutationFn: (body: { fulfilmentDate: string; assignedUserId: string; lines: CreateLine[] }) =>
      api<{ id: string }>('/api/v1/work-orders', { body }),
    onSuccess: (res, vars) => {
      const worker = workers.find((w) => w.id === vars.assignedUserId)
      setCreateNote(
        `Work order ${res.id} created for ${worker?.name ?? 'the worker'} with ${vars.lines.length} line${vars.lines.length === 1 ? '' : 's'}.`,
      )
      setDraftLines([])
      setWorkerId('')
      setPicked(null)
      setBuilder(EMPTY_BUILDER)
      setShowForm(false)
      void queryClient.invalidateQueries({ queryKey: ['packing-board'] })
      void queryClient.invalidateQueries({ queryKey: ['work-orders'] })
    },
  })

  /**
   * Generating the plan is the difference between reviewing the day's packing
   * and authoring it: a real day is ~589 store-item lines. The server caps
   * every allotment at graded stock and reports what it could not cover, so
   * the reply is worth showing in full — a supervisor needs to know which
   * items were skipped for want of stock, not just how many lines appeared.
   */
  const generate = useMutation({
    mutationFn: () =>
      api<{ created: number; workOrders: number; skipped: { item: string; reason: string }[] }>(
        `/api/v1/packing/generate?date=${date}`,
        { body: {} },
      ),
    onSuccess: (res) => {
      setGenerateResult(res)
      setCreateNote(null)
      void queryClient.invalidateQueries({ queryKey: ['packing-board'] })
      void queryClient.invalidateQueries({ queryKey: ['work-orders'] })
    },
  })

  // FR-PCK-03: cancelling a work order releases its reservation back to
  // graded stock. The endpoint existed and was audited, but nothing called it,
  // so an allotment made in error held stock hostage until it was packed.
  // PCK: Full, so Admin only.
  const { user } = useAuth()
  const canCancelWo = user?.permissions.PCK === 'full'

  const cancelWo = useMutation({
    mutationFn: (woId: string) =>
      api<{ releasedQty?: string }>(`/api/v1/work-orders/${woId}/cancel`, {
        method: 'POST',
        body: { reason: 'cancelled from packing board' },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['work-orders', date] })
      void queryClient.invalidateQueries({ queryKey: ['packing-board', date] })
      void queryClient.invalidateQueries({ queryKey: ['stock-vs-indent', date] })
    },
  })

  const reassign = useMutation({
    mutationFn: ({ woId, toUserId }: { woId: string; toUserId: string }) =>
      api<{ newWorkOrderId: string; movedLines: number }>(`/api/v1/work-orders/${woId}/reassign`, {
        body: { toUserId },
      }),
    onSuccess: (res, vars) => {
      const worker = workers.find((w) => w.id === vars.toUserId)
      setReassignNote(
        `Moved ${res.movedLines} open line${res.movedLines === 1 ? '' : 's'} to ${worker?.name ?? 'the worker'} — new work order ${res.newWorkOrderId}.`,
      )
      setReassignFor(null)
      setReassignTo('')
      void queryClient.invalidateQueries({ queryKey: ['packing-board'] })
      void queryClient.invalidateQueries({ queryKey: ['work-orders'] })
    },
  })

  function openForm() {
    setCreateNote(null)
    createWo.reset()
    setShowForm((v) => !v)
  }

  function addLine() {
    if (!picked) return
    const channel = channels.find((c) => c.id === builder.channelId) ?? null
    const store = channelStores.find((s) => s.id === builder.storeId) ?? null
    setDraftLines((lines) => [
      ...lines,
      {
        itemId: picked.id,
        label: picked.nameEn + (picked.nameHi ? ` · ${picked.nameHi}` : ''),
        uom: picked.baseUom,
        grade: builder.grade,
        targetQty: builder.targetQty.trim(),
        packCount: builder.packCount.trim(),
        channelId: builder.channelId,
        channelName: channel ? channel.name : null,
        storeId: builder.storeId,
        storeCode: store ? store.storeCode : null,
      },
    ])
    setPicked(null)
    setBuilder(EMPTY_BUILDER)
  }

  function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    createWo.mutate({
      fulfilmentDate: date,
      assignedUserId: workerId,
      lines: draftLines.map((l) => {
        const line: CreateLine = { itemId: l.itemId, grade: l.grade, targetQty: l.targetQty }
        if (l.packCount !== '') line.packCount = Number(l.packCount)
        if (l.channelId !== '') line.channelId = l.channelId
        if (l.storeId !== '') line.storeId = l.storeId
        return line
      }),
    })
  }

  const targetNum = Number(builder.targetQty)
  const canAddLine = picked !== null && Number.isFinite(targetNum) && targetNum > 0

  const totalTarget = board.reduce((sum, w) => sum + Number(w.target), 0)
  const totalPacked = board.reduce((sum, w) => sum + Number(w.packed), 0)
  const atRiskLines = board.reduce((sum, w) => sum + w.atRisk, 0)

  const createError = createWo.error instanceof Error ? createWo.error : null
  const isOverAllotted = createError instanceof ApiError && createError.status === 409

  return (
    <>
      <div className="toolbar">
        <span className="muted" style={{ fontSize: 12 }}>
          Refreshes every {REFRESH_MS / 1000}s
        </span>
        <button
          className="btn-secondary"
          type="button"
          disabled={generate.isPending}
          title="Create store-allotted work orders from today's orders, capped by graded stock"
          onClick={() => {
            setGenerateResult(null)
            generate.mutate()
          }}
        >
          {generate.isPending ? 'Generating…' : 'Generate from orders'}
        </button>
        <button className="btn-primary" type="button" onClick={openForm}>
          {showForm ? 'Close' : 'New work order'}
        </button>
      </div>

      {generate.error instanceof Error && (
        <div className="alert-error">{generate.error.message}</div>
      )}

      {/* Right above Generate, because that is where its effect is felt: a
          channel with nobody on it stops generation, and this is the fix. */}
      <SupervisorCategories />
      <PackerRota />

      {generateResult && (
        <div className={generateResult.created > 0 ? 'alert-warn' : 'alert-error'}>
          {generateResult.created > 0 ? (
            <>
              Assigned <strong>{generateResult.created}</strong> store line
              {generateResult.created === 1 ? '' : 's'} across {generateResult.workOrders} work
              order{generateResult.workOrders === 1 ? '' : 's'}, capped by graded stock.
            </>
          ) : (
            <>Nothing could be assigned — grade and confirm stock first.</>
          )}
          {generateResult.skipped.length > 0 && (
            <>
              {' '}
              <strong>{generateResult.skipped.length}</strong> item
              {generateResult.skipped.length === 1 ? '' : 's'} skipped for want of stock
              {generateResult.skipped.length <= 6 && (
                <>: {generateResult.skipped.map((s) => s.item).join(', ')}</>
              )}
              .
            </>
          )}
        </div>
      )}

      {evidence.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <h2 className="section-title">Wastage &amp; shortage evidence</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Wastage</th>
                  <th className="num">Shortage</th>
                  <th>Reason</th>
                  <th>Packer</th>
                  <th>When</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {evidence.map((e) => (
                  <tr key={e.id}>
                    <td>
                      {e.nameEn} <span className="muted">({e.nameHi})</span>
                    </td>
                    <td className="num">
                      {Number(e.wastageQty) > 0 ? formatQty(e.wastageQty) : <span className="muted">—</span>}
                    </td>
                    <td className="num">
                      {Number(e.shortageQty) > 0 ? formatQty(e.shortageQty) : <span className="muted">—</span>}
                    </td>
                    <td>
                      {e.reasonCode && <div>{e.reasonCode}</div>}
                      {e.shortageReasonCode && <div className="muted">short: {e.shortageReasonCode}</div>}
                      {!e.reasonCode && !e.shortageReasonCode && <span className="muted">—</span>}
                    </td>
                    <td>{e.packer ?? <span className="muted">—</span>}</td>
                    <td className="muted">{formatDateTime(e.ts)}</td>
                    <td>
                      {e.mediaId ? (
                        <MediaViewer
                          mediaId={e.mediaId}
                          kind={e.mediaKind}
                          label={e.mediaKind?.includes('video') ? '▶ Video' : 'Photo'}
                        />
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {createNote && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Created</span>{' '}
          <span className="muted">{createNote}</span>
        </p>
      )}
      {reassignNote && (
        <p style={{ margin: '0 0 12px' }}>
          <span className="pill pill-green">Reassigned</span>{' '}
          <span className="muted">{reassignNote}</span>
        </p>
      )}

      {boardQuery.error instanceof Error && (
        <div className="alert-error">{boardQuery.error.message}</div>
      )}
      {workOrdersQuery.error instanceof Error && (
        <div className="alert-error">{workOrdersQuery.error.message}</div>
      )}

      {showForm && (
        <form className="panel" onSubmit={onCreate}>
          <p className="panel-title">New work order — {date}</p>

          {createError !== null && (
            <div className="alert-error">
              {isOverAllotted && <strong>Over-allotted. </strong>}
              {createError.message}
            </div>
          )}

          <div className="form-grid">
            <label className="field">
              Assign to
              <select
                className="input"
                value={workerId}
                onChange={(e) => setWorkerId(e.target.value)}
                required
              >
                <option value="">Select worker</option>
                <WorkerOptions workers={workers} />
              </select>
            </label>
          </div>

          <p className="section-title" style={{ margin: '14px 0 8px' }}>Lines</p>

          {draftLines.length > 0 && (
            <div className="table-wrap" style={{ marginBottom: 10 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Grade</th>
                    <th className="num">Target</th>
                    <th className="num">Packs</th>
                    <th>Channel / store</th>
                    <th style={{ width: 70 }} aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {draftLines.map((l, i) => (
                    <tr key={`${l.itemId}-${i}`}>
                      <td>{l.label}</td>
                      <td>
                        <span className="chip">Grade {l.grade}</span>
                      </td>
                      <td className="num">
                        {formatQty(l.targetQty)} <span className="muted">{l.uom}</span>
                      </td>
                      <td className="num">{l.packCount !== '' ? l.packCount : '—'}</td>
                      <td className="muted">
                        {l.channelName ?? '—'}
                        {l.storeCode ? ` · ${l.storeCode}` : ''}
                      </td>
                      <td>
                        <button
                          className="btn-secondary"
                          type="button"
                          style={{ padding: '3px 8px', fontSize: 12 }}
                          onClick={() => setDraftLines(draftLines.filter((_, j) => j !== i))}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {picked === null ? (
            <ItemSearch onPick={setPicked} />
          ) : (
            <>
              <p style={{ margin: '0 0 4px' }}>
                <strong>{picked.nameEn}</strong>
                {picked.nameHi && <span className="muted"> · {picked.nameHi}</span>}{' '}
                <span className="chip">{picked.productCode}</span>{' '}
                <button
                  className="btn-secondary"
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 12 }}
                  onClick={() => setPicked(null)}
                >
                  Change item
                </button>
              </p>
              <StockStrip item={picked} stock={stockByItem.get(picked.id)} />

              <div className="form-grid" style={{ marginTop: 10 }}>
                <label className="field">
                  Grade
                  <span style={{ display: 'flex', gap: 6 }}>
                    {(['A', 'B'] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        className={builder.grade === g ? 'btn-primary' : 'btn-secondary'}
                        style={{ padding: '5px 14px' }}
                        onClick={() => setBuilder({ ...builder, grade: g })}
                        aria-pressed={builder.grade === g}
                      >
                        {g}
                      </button>
                    ))}
                  </span>
                </label>
                <label className="field">
                  Target qty ({picked.baseUom})
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.1"
                    value={builder.targetQty}
                    onChange={(e) => setBuilder({ ...builder, targetQty: e.target.value })}
                    placeholder="60"
                  />
                </label>
                <label className="field">
                  Pack count
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="1"
                    value={builder.packCount}
                    onChange={(e) => setBuilder({ ...builder, packCount: e.target.value })}
                    placeholder="optional"
                  />
                </label>
                <label className="field">
                  Channel
                  <select
                    className="input"
                    value={builder.channelId}
                    onChange={(e) =>
                      setBuilder({ ...builder, channelId: e.target.value, storeId: '' })
                    }
                  >
                    <option value="">Any channel</option>
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Store
                  <select
                    className="input"
                    value={builder.storeId}
                    onChange={(e) => setBuilder({ ...builder, storeId: e.target.value })}
                    disabled={builder.channelId === ''}
                  >
                    <option value="">
                      {builder.channelId === '' ? 'Pick a channel first' : 'Any store'}
                    </option>
                    {channelStores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeCode} — {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field" style={{ justifyContent: 'flex-end' }}>
                  <span aria-hidden="true">&nbsp;</span>
                  <button
                    className="btn-secondary"
                    type="button"
                    disabled={!canAddLine}
                    onClick={addLine}
                  >
                    Add line
                  </button>
                </label>
              </div>
            </>
          )}

          <div className="form-actions">
            <button
              className="btn-primary"
              type="submit"
              disabled={createWo.isPending || workerId === '' || draftLines.length === 0}
            >
              {createWo.isPending
                ? 'Creating…'
                : `Create work order${draftLines.length > 0 ? ` (${draftLines.length} line${draftLines.length === 1 ? '' : 's'})` : ''}`}
            </button>
            <button className="btn-secondary" type="button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="metric-grid">
        <div className="metric-card">
          <p className="metric-label">Total target</p>
          <p className="metric-value">{formatQty(totalTarget)} {boardUnit}</p>
          <p className="metric-sub">
            {boardBases.length > 1
              ? `across all workers · mixes ${boardBases.join(' and ')}`
              : 'across all workers'}
          </p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Total packed</p>
          <p className="metric-value">{formatQty(totalPacked)} {boardUnit}</p>
          <p className="metric-sub">
            {totalTarget > 0 ? `${Math.round((totalPacked / totalTarget) * 100)}% of target` : 'no target yet'}
          </p>
        </div>
        <div className="metric-card">
          <p className="metric-label">Workers</p>
          <p className="metric-value">{board.length}</p>
          <p className="metric-sub">on the board today</p>
        </div>
        <div className="metric-card">
          <p className="metric-label">At-risk lines</p>
          <p className="metric-value">{atRiskLines}</p>
          <p className="metric-sub">{atRiskLines > 0 ? 'need attention' : 'all on track'}</p>
        </div>
      </div>

      <h2 className="section-title">Workers</h2>
      <div className="table-wrap" style={{ marginBottom: 20 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Worker</th>
              <th className="num">Target</th>
              <th className="num">Packed</th>
              <th className="num">Open lines</th>
              <th>At risk</th>
            </tr>
          </thead>
          <tbody>
            {boardQuery.isPending && (
              <tr>
                <td colSpan={5} className="muted">Loading…</td>
              </tr>
            )}
            {!boardQuery.isPending && board.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No workers on the board for this date — create a work order to get packing
                  started.
                </td>
              </tr>
            )}
            {board.map((w) => (
              <tr key={w.userId}>
                <td>{w.name}</td>
                <td className="num">{formatQty(w.target)}</td>
                <td className="num" style={{ whiteSpace: 'nowrap' }}>
                  {formatQty(w.packed)}
                  <ProgressBar packed={w.packed} target={w.target} />
                </td>
                <td className="num">{w.openLines}</td>
                <td>
                  {w.atRisk > 0 ? (
                    <span className="pill pill-amber">{w.atRisk} at risk</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {unassigned.length > 0 && (
        <>
          <h2 className="section-title">
            Unassigned{' '}
            <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>
              — pooled items no packer holds yet
            </span>
          </h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Category</th>
                  <th className="num">Target</th>
                  <th>Channel / store</th>
                  <th>Owner</th>
                </tr>
              </thead>
              <tbody>
                {unassigned.map((o) => (
                  <tr key={o.lineId}>
                    <td>{o.itemName}</td>
                    <td className="muted">{o.category}</td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      {formatQty(o.targetQty)} <span className="muted">{o.baseUom}</span>
                    </td>
                    <td className="muted">
                      {o.channelName ?? '—'}
                      {o.storeCode ? ` · ${o.storeCode}` : ''}
                    </td>
                    <td>
                      {o.hasSupervisor ? (
                        <span className="pill pill-amber">awaiting supervisor</span>
                      ) : (
                        /* No supervisor is even responsible for this category — it
                           will sit unpacked until someone is assigned it. */
                        <span className="pill pill-red">no supervisor</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2 className="section-title">Work orders</h2>
      {boardChannels.length > 1 && (
        /* Only when there is a real choice to make: one channel means the
           filter can only ever return the board already on screen. */
        <label className="field" style={{ maxWidth: 240, marginBottom: 8 }}>
          Channel
          <select
            className="input"
            value={channel ?? ''}
            onChange={(e) => setChannel(e.target.value === '' ? null : e.target.value)}
          >
            <option value="">All channels</option>
            {boardChannels.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
      )}
      {!workOrdersQuery.isPending && visibleOrders.length === 0 && (
        <p className="muted" style={{ fontSize: 13 }}>
          {workOrders.length === 0
            ? 'No work orders for this date yet.'
            : `No work orders for ${channel} on this date.`}
        </p>
      )}
      {visibleOrders.map((wo) => (
        <div className="table-wrap" key={wo.id} style={{ marginBottom: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 12px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--bg-muted)',
            }}
          >
            <strong>{wo.assignedName}</strong>
            <span className="muted" style={{ fontSize: 12 }}>{wo.id}</span>
            <WoStatusPill status={wo.status} />
            <span className="toolbar-spacer" />
            <button
              className="btn-secondary"
              type="button"
              style={{ padding: '4px 10px', fontSize: 12 }}
              onClick={() => {
                reassign.reset()
                setReassignNote(null)
                setReassignTo('')
                setReassignFor((v) => (v === wo.id ? null : wo.id))
              }}
            >
              Reassign
            </button>
            {canCancelWo && wo.status !== 'cancelled' && (
              <button
                className="btn-secondary"
                type="button"
                style={{ padding: '4px 10px', fontSize: 12 }}
                disabled={cancelWo.isPending}
                title="Cancel this work order and release its reserved graded stock"
                onClick={() => {
                  if (window.confirm('Cancel this work order? Its open lines are released back to graded stock.')) {
                    cancelWo.mutate(wo.id)
                  }
                }}
              >
                Cancel work order
              </button>
            )}
          </div>
          {cancelWo.error instanceof Error && (
            <div className="alert-error">{cancelWo.error.message}</div>
          )}

          {reassignFor === wo.id && (
            <div
              style={{
                padding: '10px 12px',
                borderBottom: '1px solid var(--border)',
                background: 'var(--bg-muted)',
              }}
            >
              {reassign.error instanceof Error && (
                <div className="alert-error">{reassign.error.message}</div>
              )}
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <label className="field">
                  Move open lines to
                  <select
                    className="input"
                    style={{ width: 220 }}
                    value={reassignTo}
                    onChange={(e) => setReassignTo(e.target.value)}
                  >
                    <option value="">Select worker</option>
                    <WorkerOptions workers={workers} exclude={wo.assignedUserId} />
                  </select>
                </label>
                <button
                  className="btn-primary"
                  type="button"
                  disabled={reassignTo === '' || reassign.isPending}
                  onClick={() => reassign.mutate({ woId: wo.id, toUserId: reassignTo })}
                >
                  {reassign.isPending ? 'Moving…' : 'Move lines'}
                </button>
                <button
                  className="btn-secondary"
                  type="button"
                  onClick={() => setReassignFor(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <table className="table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Grade</th>
                <th>Store</th>
                <th className="num">Packs</th>
                <th className="num">Packed / target</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {wo.lines.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.nameEn}
                    {l.nameHi && <span className="muted"> · {l.nameHi}</span>}
                  </td>
                  <td>
                    <span className="chip">Grade {l.grade}</span>
                  </td>
                  <td className="muted">{l.storeCode ?? '—'}</td>
                  <td className="num">{l.packCount ?? '—'}</td>
                  <td className="num">
                    {formatQty(l.packedQty)} / {formatQty(l.targetQty)}
                  </td>
                  <td>
                    <LineStatusPill status={l.status} atRisk={l.atRisk} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </>
  )
}
