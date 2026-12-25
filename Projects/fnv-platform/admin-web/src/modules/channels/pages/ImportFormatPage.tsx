import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { api } from '../../../lib/api'
import type {
  Channel,
  ImportFormatConfig,
  ImportFormatPreviewResult,
  ImportFormatVersion,
} from '../../../lib/apiTypes'

/**
 * Channel onboarding: map a marketplace's spreadsheet columns onto system
 * fields, try the mapping against a real sample file, then save it as a new
 * version (FR-CHN-05).
 *
 * The sample-file step is the point of the page. Header text has to match
 * exactly, and the real files are full of traps — Flipkart's unit column is
 * spelled "UMO", and a "Total" column becomes a phantom store if it isn't
 * ignored. Without a dry run the only way to find that out was to run a live
 * import and read the rejections.
 */

interface FieldSpec {
  key: string
  label: string
  help: string
  /** Supplied by the grid in a matrix sheet, so not mapped as a column. */
  longOnly?: boolean
}

const FIELDS: FieldSpec[] = [
  {
    key: 'channel_code',
    label: 'Item code',
    help: "The marketplace's own product code. Item matching keys on this, so it is almost always required.",
  },
  {
    key: 'item_name',
    label: 'Item name',
    help: 'Shown in quarantine so a person can recognise an unmatched product.',
  },
  {
    key: 'store_code',
    label: 'Store code',
    help: 'Long layout only — in a matrix sheet the store is the column header itself.',
    longOnly: true,
  },
  {
    key: 'qty',
    label: 'Quantity',
    help: 'Long layout only — in a matrix sheet the quantity is the cell value.',
    longOnly: true,
  },
  {
    key: 'uom',
    label: 'Unit of measure',
    help: 'Usually leave this unmapped. Marketplace "UOM" columns hold a pack size ("3 pieces", "250 g"), not a unit — mapping one makes every row fail conversion. Unmapped means the quantity is a count of packs.',
  },
  {
    key: 'rate',
    label: 'Rate',
    help: 'Optional. Do not map a consumer price such as MRP — this value becomes the billed rate.',
  },
]

const NOT_MAPPED = ''

const BLANK: ImportFormatConfig = {
  header_row: 1,
  layout: 'matrix',
  columns: {},
  mandatory_fields: ['channel_code'],
  ignore_columns: [],
}

export default function ImportFormatPage() {
  const { id } = useParams<{ id: string }>()
  const queryClient = useQueryClient()

  const [config, setConfig] = useState<ImportFormatConfig>(BLANK)
  const [sample, setSample] = useState<File | null>(null)
  const [loadedFrom, setLoadedFrom] = useState<number | null>(null)
  const [saved, setSaved] = useState<number | null>(null)

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => api<{ channels: Channel[] }>('/api/v1/channels'),
  })
  const channel = channelsQuery.data?.channels.find((c) => c.id === id)

  const historyQuery = useQuery({
    queryKey: ['channels', id, 'format-history'],
    queryFn: () =>
      api<{ history: ImportFormatVersion[] }>(`/api/v1/channels/${id}/import-format/history`),
    enabled: id !== undefined,
  })
  // Depend on the query's own array, not on a `?? []` fallback: a fresh []
  // every render would re-run the effect below on every render.
  const historyData = historyQuery.data?.history
  const history = historyData ?? []

  // Start from the channel's active version so an edit is a tweak, not a
  // rewrite from scratch.
  useEffect(() => {
    if (loadedFrom !== null || !historyData || historyData.length === 0) return
    const active = Number(channel?.activeFormatVersion)
    const version = historyData.find((h) => h.version === active) ?? historyData[0]
    if (version) {
      setConfig({ ...BLANK, ...version.config })
      setLoadedFrom(version.version)
    }
  }, [historyData, channel, loadedFrom])

  const preview = useMutation({
    mutationFn: ({ file, cfg }: { file: File; cfg: ImportFormatConfig }) => {
      const body = new FormData()
      body.append('file', file)
      // A field marked required before any column is chosen is unconfigured,
      // not misconfigured — sending it makes the very first dry run fail with
      // 'expected header ""' before the operator has done anything. Saving
      // still sends the real config, and the server validates it in full.
      body.append(
        'config',
        JSON.stringify({
          ...cfg,
          mandatory_fields: cfg.mandatory_fields.filter((f) => cfg.columns[f]),
        }),
      )
      return api<ImportFormatPreviewResult>(
        `/api/v1/channels/${id}/import-format/preview`,
        { body },
      )
    },
  })

  // Re-run the dry run whenever the mapping changes, so the effect of a change
  // is visible immediately rather than after an explicit re-check.
  const configKey = JSON.stringify(config)
  const runPreview = preview.mutate
  useEffect(() => {
    if (!sample) return
    const timer = setTimeout(() => {
      runPreview({ file: sample, cfg: JSON.parse(configKey) as ImportFormatConfig })
    }, 350)
    return () => clearTimeout(timer)
  }, [sample, configKey, runPreview])

  const save = useMutation({
    mutationFn: (cfg: ImportFormatConfig) =>
      api<{ version: number }>(`/api/v1/channels/${id}/import-format`, {
        method: 'PUT',
        body: cfg,
      }),
    onSuccess: (res) => {
      setSaved(res.version)
      setLoadedFrom(res.version)
      void queryClient.invalidateQueries({ queryKey: ['channels'] })
      void queryClient.invalidateQueries({ queryKey: ['channels', id, 'format-history'] })
    },
  })

  const result = preview.data
  const headers = result?.preview.headers ?? []
  const isMatrix = config.layout !== 'long'

  const setColumn = useCallback((field: string, header: string) => {
    setSaved(null)
    setConfig((c) => {
      const columns = { ...c.columns }
      if (header === NOT_MAPPED) delete columns[field]
      else columns[field] = header
      // A field that is no longer mapped cannot stay mandatory — the server
      // rejects a mandatory field with no column mapping.
      const mandatory = c.mandatory_fields.filter(
        (f) => f === field ? header !== NOT_MAPPED : true,
      )
      return { ...c, columns, mandatory_fields: mandatory }
    })
  }, [])

  const toggleMandatory = useCallback((field: string) => {
    setSaved(null)
    setConfig((c) => ({
      ...c,
      mandatory_fields: c.mandatory_fields.includes(field)
        ? c.mandatory_fields.filter((f) => f !== field)
        : [...c.mandatory_fields, field],
    }))
  }, [])

  const setIgnored = useCallback((header: string, ignore: boolean) => {
    setSaved(null)
    setConfig((c) => {
      const current = c.ignore_columns ?? []
      return {
        ...c,
        ignore_columns: ignore
          ? [...current, header]
          : current.filter((h) => h.toLowerCase() !== header.toLowerCase()),
      }
    })
  }, [])

  function onSample(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null
    setSample(file)
    preview.reset()
  }

  // The server rejects a config with no mandatory fields, and one whose
  // mandatory field has no column — surface that here instead of on submit.
  const blockingReason = useMemo(() => {
    if (Object.keys(config.columns).length === 0) return 'Map at least one column.'
    if (config.mandatory_fields.length === 0) return 'Mark at least one field as required.'
    const orphan = config.mandatory_fields.find((f) => !config.columns[f])
    if (orphan) return `"${orphan}" is required but has no column mapped.`
    return null
  }, [config])

  return (
    <>
      <Link className="back-link" to="/channels">
        ← All channels
      </Link>

      <div className="title-row">
        <h2 className="page-title">Import format — {channel?.name ?? 'channel'}</h2>
        {channel && <span className="chip">{channel.code}</span>}
        {loadedFrom !== null && (
          <span className="muted">editing from version {loadedFrom}</span>
        )}
      </div>

      <p className="helper-text" style={{ marginTop: 0 }}>
        Tell the system which spreadsheet columns mean what, then try it against a real file from
        the marketplace before saving. Saving creates a new version; earlier versions are kept.
      </p>

      {channelsQuery.error instanceof Error && (
        <div className="alert-error">{channelsQuery.error.message}</div>
      )}
      {save.error instanceof Error && <div className="alert-error">{save.error.message}</div>}
      {saved !== null && (
        <div className="alert-warn">
          Saved as version {saved}. New imports for this channel use it from now on.
        </div>
      )}

      <div className="panel">
        <p className="panel-title">1 · Sheet shape</p>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <label className="field">
            <span>Layout</span>
            <select
              className="input"
              value={config.layout ?? 'matrix'}
              onChange={(e) => {
                setSaved(null)
                setConfig((c) => ({ ...c, layout: e.target.value as 'long' | 'matrix' }))
              }}
            >
              <option value="matrix">Matrix — one column per store</option>
              <option value="long">Long — one row per store and item</option>
            </select>
          </label>
          <label className="field">
            <span>Header row</span>
            <input
              className="input"
              type="number"
              min="1"
              value={config.header_row}
              onChange={(e) => {
                setSaved(null)
                setConfig((c) => ({ ...c, header_row: Number(e.target.value) || 1 }))
              }}
            />
          </label>
          <label className="field">
            <span>Sheet name</span>
            <input
              className="input"
              placeholder="first sheet"
              value={config.sheet_name ?? ''}
              onChange={(e) => {
                setSaved(null)
                setConfig((c) => ({ ...c, sheet_name: e.target.value || undefined }))
              }}
            />
          </label>
        </div>
        <p className="helper-text">
          {isMatrix
            ? 'Matrix: every column that you do not map and do not ignore becomes a store, using the header text as the store code.'
            : 'Long: each row names its own store and quantity, so those two need columns.'}
        </p>
      </div>

      <div className="panel">
        <p className="panel-title">2 · Sample file</p>
        <input type="file" accept=".xlsx" onChange={onSample} aria-label="Sample order file" />
        {sample && (
          <span className="muted" style={{ marginLeft: 10 }}>
            {sample.name}
            {preview.isPending && ' — checking…'}
          </span>
        )}
        {!sample && (
          <p className="helper-text">
            Upload a real order file. Nothing is imported — no indent, no stores, no orders.
          </p>
        )}
        {preview.error instanceof Error && (
          <div className="alert-error" style={{ marginTop: 10 }}>
            {preview.error.message}
          </div>
        )}
        {result?.error && (
          <div className="alert-error" style={{ marginTop: 10 }}>
            {result.error}
          </div>
        )}
        {result && result.preview.sheets.length > 1 && (
          <p className="helper-text">
            Sheets in this file: {result.preview.sheets.join(', ')} — reading{' '}
            <strong>{result.preview.sheet}</strong>.
          </p>
        )}
      </div>

      <div className="panel">
        <p className="panel-title">3 · Column mapping</p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Field</th>
                <th>Column in the file</th>
                <th>Required</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {FIELDS.filter((f) => !(isMatrix && f.longOnly)).map((f) => {
                const value = config.columns[f.key] ?? NOT_MAPPED
                const unresolved = result?.preview.unresolved.includes(f.key) ?? false
                return (
                  <tr key={f.key}>
                    <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{f.label}</td>
                    <td>
                      {headers.length > 0 ? (
                        <select
                          className="input"
                          value={headers.includes(value) ? value : NOT_MAPPED}
                          onChange={(e) => setColumn(f.key, e.target.value)}
                          aria-label={`Column for ${f.label}`}
                        >
                          <option value={NOT_MAPPED}>— not mapped —</option>
                          {headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="input"
                          placeholder="exact header text"
                          value={value}
                          onChange={(e) => setColumn(f.key, e.target.value)}
                          aria-label={`Column for ${f.label}`}
                        />
                      )}
                      {unresolved && (
                        <>
                          {' '}
                          <span className="pill pill-amber">not in this file</span>
                        </>
                      )}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={config.mandatory_fields.includes(f.key)}
                        disabled={value === NOT_MAPPED}
                        onChange={() => toggleMandatory(f.key)}
                        aria-label={`${f.label} is required`}
                      />
                    </td>
                    <td className="muted" style={{ fontSize: 12, maxWidth: 380 }}>
                      {f.help}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {headers.length === 0 && (
          <p className="helper-text">
            Upload a sample above to pick columns from a list instead of typing header text.
          </p>
        )}
      </div>

      {isMatrix && result && !result.error && (
        <div className="panel">
          <p className="panel-title">4 · Stores detected</p>
          {result.preview.storeColumns.length === 0 ? (
            <div className="alert-error">
              No store columns. Every header is either mapped or ignored.
            </div>
          ) : (
            <p style={{ margin: '0 0 8px' }}>
              {result.preview.storeColumns.map((h) => (
                <button
                  key={h}
                  type="button"
                  className="chip"
                  title="Not a store — ignore this column"
                  onClick={() => setIgnored(h, true)}
                  style={{ marginRight: 6, marginBottom: 6, cursor: 'pointer' }}
                >
                  {h} ✕
                </button>
              ))}
            </p>
          )}
          <p className="helper-text">
            These headers become stores. Click one to ignore it — totals and category columns
            belong in the ignored list, not in the store list.
          </p>
          {(config.ignore_columns?.length ?? 0) > 0 && (
            <p style={{ margin: '8px 0 0' }}>
              <span className="muted" style={{ fontSize: 12 }}>
                Ignored:{' '}
              </span>
              {config.ignore_columns?.map((h) => (
                <button
                  key={h}
                  type="button"
                  className="pill pill-amber"
                  title="Treat as a store again"
                  onClick={() => setIgnored(h, false)}
                  style={{ marginRight: 6, cursor: 'pointer', border: 'none' }}
                >
                  {h} ↩
                </button>
              ))}
            </p>
          )}
        </div>
      )}

      {result && !result.error && result.rows && (
        <div className="panel">
          <p className="panel-title">5 · What would be imported</p>
          <p style={{ margin: '0 0 8px' }}>
            <span className="pill pill-green">{result.rowsParsed} rows</span>{' '}
            {(result.rejected?.length ?? 0) > 0 ? (
              <span className="pill pill-amber">{result.rejected?.length} rejected</span>
            ) : (
              <span className="muted">nothing rejected</span>
            )}
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Item code</th>
                  <th>Item name</th>
                  <th className="num">Qty</th>
                  <th>UOM</th>
                  <th className="num">Rate</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={`${r.RowNumber}-${r.StoreCode}-${i}`}>
                    <td>{r.StoreCode}</td>
                    <td>{r.ChannelCode}</td>
                    <td>{r.ItemName}</td>
                    <td className="num">{r.Qty}</td>
                    <td>{r.UOM || <span className="muted">—</span>}</td>
                    <td className="num">{r.Rate || <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="helper-text">
            First {result.rows.length} of {result.rowsParsed}. Check a store name and a quantity
            against the spreadsheet before saving.
          </p>
          {(result.rejected?.length ?? 0) > 0 && (
            <div className="alert-warn" style={{ marginTop: 8 }}>
              {result.rejected?.slice(0, 5).map((rej, i) => (
                <div key={i}>
                  Row {rej.RowNumber}: {rej.Reason}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="form-actions">
        <button
          className="btn-primary"
          type="button"
          disabled={save.isPending || blockingReason !== null}
          title={blockingReason ?? 'Save as a new version'}
          onClick={() => save.mutate(config)}
        >
          {save.isPending ? 'Saving…' : 'Save as new version'}
        </button>
        {blockingReason && <span className="muted">{blockingReason}</span>}
        {!blockingReason && !sample && (
          <span className="muted">Tip: try a sample file first.</span>
        )}
      </div>

      {history.length > 0 && (
        <div className="panel">
          <p className="panel-title">Version history</p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Layout</th>
                  <th>Mapped columns</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.version}>
                    <td>
                      {h.version}
                      {String(h.version) === String(channel?.activeFormatVersion) && (
                        <>
                          {' '}
                          <span className="pill pill-green">active</span>
                        </>
                      )}
                    </td>
                    <td>{h.config.layout ?? 'long'}</td>
                    <td className="muted" style={{ fontSize: 12 }}>
                      {Object.entries(h.config.columns ?? {})
                        .map(([f, col]) => `${f}→${col}`)
                        .join(', ')}
                    </td>
                    <td>
                      <button
                        className="btn-secondary"
                        type="button"
                        onClick={() => {
                          setConfig({ ...BLANK, ...h.config })
                          setLoadedFrom(h.version)
                          setSaved(null)
                        }}
                      >
                        Load
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}
