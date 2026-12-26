/** 身份管理 tab（P1·别名 / 归并审计 / 撤销）：别名 chips 增删、手动合并、审计。 */
import { useEffect, useState } from 'react'

import { unwrap, type IdentityOverviewView } from './protocol.ts'
import type { KbRuntime, Translate } from './runtime.ts'
import { RPC_CHANNEL } from './runtime.ts'

function fmtAt(at: number): string {
  return new Date(at).toLocaleString()
}

export function IdentityTab(props: { readonly runtime: KbRuntime; readonly t: Translate; readonly kbId: string }): React.ReactElement {
  const { runtime, t, kbId } = props
  const [query, setQuery] = useState('')
  const [overview, setOverview] = useState<IdentityOverviewView | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [sourceId, setSourceId] = useState<number | null>(null)
  const [targetId, setTargetId] = useState<number | null>(null)

  const fetchOverview = async (q: string): Promise<IdentityOverviewView> =>
    unwrap<IdentityOverviewView>(runtime.rpc.call(RPC_CHANNEL, 'identity', { id: kbId, query: q, limit: 50 }))

  const load = async (q: string): Promise<void> => {
    setBusy(true)
    setErr(null)
    try { setOverview(await fetchOverview(q)) } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }

  useEffect(() => { void load('') }, [kbId])

  const run = async (noticeKey: string, action: () => Promise<unknown>, after?: () => void): Promise<void> => {
    setBusy(true)
    setErr(null)
    try {
      await action()
      after?.()
      runtime.pushNotice(t(noticeKey))
      setOverview(await fetchOverview(query))
    } catch (error) {
      setErr(`${t('identityActionFailed')}: ${error instanceof Error ? error.message : String(error)}`)
    } finally { setBusy(false) }
  }

  const addAlias = (entityId: number): void => {
    const alias = (drafts[entityId] ?? '').trim()
    if (alias === '') return
    void run('noticeAliasAdded', () => unwrap(runtime.rpc.call(RPC_CHANNEL, 'addAlias', { id: kbId, entityId, alias })), () => {
      setDrafts(prev => ({ ...prev, [entityId]: '' }))
    })
  }

  const merge = (): void => {
    if (sourceId === null || targetId === null || sourceId === targetId || overview === null) return
    const s = overview.entities.find(e => e.id === sourceId)
    const tg = overview.entities.find(e => e.id === targetId)
    // eslint-disable-next-line no-alert
    if (!window.confirm(t('mergeConfirm', { source: s?.name ?? String(sourceId), target: tg?.name ?? String(targetId) }))) return
    void run('noticeMerged', () => unwrap(runtime.rpc.call(RPC_CHANNEL, 'mergeEntities', { id: kbId, sourceId, targetId })), () => {
      setSourceId(null)
      setTargetId(null)
      setDrafts({})
    })
  }

  const undo = (auditId: number): void => {
    void run('noticeMergeUndone', () => unwrap(runtime.rpc.call(RPC_CHANNEL, 'undoMerge', { id: kbId, auditId })))
  }

  const split = (auditId: number, name: string, targetName: string): void => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(t('splitMergeConfirm', { name, target: targetName }))) return
    void run('noticeMergeSplit', () => unwrap(runtime.rpc.call(RPC_CHANNEL, 'splitMerge', { id: kbId, auditId })))
  }

  return (
    <div>
      <p className='gv-sub'>{t('identityHint')}</p>
      <div className='gv-actions'>
        <input
          value={query}
          placeholder={t('identitySearchPlaceholder')}
          aria-label={t('identitySearchPlaceholder')}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void load(query) }}
        />
        <button className='gv-btn' disabled={busy} onClick={() => void load(query)}>{t('identitySearchButton')}</button>
        {overview !== null && <span className='gv-sub'>{t('identityRule', { rule: overview.ruleVersion, n: overview.entities.length })}</span>}
      </div>
      {err !== null && <div className='gv-error'>{err}</div>}
      {busy && overview === null && <p className='gv-sub'>{t('loading')}</p>}
      {overview !== null && (
        <>
          <h4>{t('identityEntities', { n: overview.entities.length })}</h4>
          {overview.entities.length === 0 && <p className='gv-sub'>{t('identityNoEntities')}</p>}
          {overview.entities.map(e => (
            <div className='gv-card' key={e.id} style={{ marginTop: 8 }}>
              <div className='gv-card-head'>
                <span className='gv-name'>{e.name}</span>
                <span className='gv-badge'>{e.type}</span>
                <span className='gv-sub'>#{e.id} · {t('identityDegree')} {e.degree}</span>
              </div>
              <div className='gv-actions'>
                {e.aliases.length === 0 && <span className='gv-sub'>{t('identityNoAliases')}</span>}
                {e.aliases.map(a => (
                  <span className='gv-badge' key={`${e.id}:${a}`}>
                    {a}
                    <button
                      className='gv-btn'
                      disabled={busy}
                      title={t('removeAlias')}
                      aria-label={`${t('removeAlias')} ${a}`}
                      onClick={() => void run('noticeAliasRemoved', () => unwrap(runtime.rpc.call(RPC_CHANNEL, 'removeAlias', { id: kbId, entityId: e.id, alias: a })))}
                    >×</button>
                  </span>
                ))}
              </div>
              <div className='gv-actions'>
                <input
                  value={drafts[e.id] ?? ''}
                  placeholder={t('identityAliasPlaceholder')}
                  aria-label={t('identityAliasPlaceholder')}
                  onChange={ev => setDrafts(prev => ({ ...prev, [e.id]: ev.target.value }))}
                  onKeyDown={ev => { if (ev.key === 'Enter') addAlias(e.id) }}
                />
                <button className='gv-btn' disabled={busy || (drafts[e.id] ?? '').trim() === ''} onClick={() => addAlias(e.id)}>{t('addAlias')}</button>
              </div>
            </div>
          ))}

          <h4>{t('identityMergeTitle')}</h4>
          <div className='gv-actions'>
            <select value={sourceId ?? ''} disabled={busy} onChange={ev => {
              const v = ev.target.value === '' ? null : Number(ev.target.value)
              setSourceId(v)
              if (v !== null && v === targetId) setTargetId(null)
            }}>
              <option value=''>{t('mergeSelectSource')}</option>
              {overview.entities.map(e => <option key={e.id} value={e.id}>{e.name} (#{e.id})</option>)}
            </select>
            <span>→</span>
            <select value={targetId ?? ''} disabled={busy} onChange={ev => setTargetId(ev.target.value === '' ? null : Number(ev.target.value))}>
              <option value=''>{t('mergeSelectTarget')}</option>
              {overview.entities.filter(e => e.id !== sourceId).map(e => <option key={e.id} value={e.id}>{e.name} (#{e.id})</option>)}
            </select>
            <button className='gv-btn gv-btn-danger' disabled={busy || sourceId === null || targetId === null || sourceId === targetId} onClick={merge}>{t('mergeAction')}</button>
          </div>
          <p className='gv-sub'>{t('mergeHint')}</p>

          <h4>{t('identityMergeAuditTitle')}</h4>
          {overview.merges.length === 0 && <p className='gv-sub'>{t('identityMergeEmpty')}</p>}
          {overview.merges.map(m => (
            <div className='gv-notice' style={{ marginTop: 6 }} key={m.id}>
              <span>
                #{m.id} · {m.rule} · {m.sourceName} → {m.targetName} · {m.score.toFixed(2)} · {fmtAt(m.at)}
                {m.undoneAt !== null ? ` · ${t('mergeUndone')}` : ''}
                {m.splitAt !== null ? ` · ${t('splitDone')}` : ''}
              </span>
              {m.canUndo && <button className='gv-btn' disabled={busy} onClick={() => undo(m.id)}>{t('undoMerge')}</button>}
              {m.canSplit && <button className='gv-btn' disabled={busy} onClick={() => split(m.id, m.sourceName, m.targetName)}>{t('splitMerge')}</button>}
            </div>
          ))}

          <h4>{t('identityAliasAuditTitle')}</h4>
          {overview.aliasAudit.length === 0 && <p className='gv-sub'>{t('identityAliasAuditEmpty')}</p>}
          {overview.aliasAudit.slice(0, 10).map(a => (
            <div className='gv-sub' key={a.id}>#{a.entityId} · {a.alias} · {a.action} · {a.actor} · {fmtAt(a.at)}</div>
          ))}
        </>
      )}
    </div>
  )
}
