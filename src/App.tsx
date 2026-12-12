import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  baseTokenAddress,
  dexName,
  fetchNewPools,
  fetchTokensMulti,
  type IncludedToken,
  type Pool,
} from './lib/gecko'
import { fmtAge, fmtPct, fmtPrice, fmtUsd, shortAddr } from './lib/format'
import { loadAlerts, loadLastWallet, loadWatchlist, saveAlerts, saveLastWallet, saveWatchlist, type AlertEvent, type WatchedToken } from './lib/store'
import { connectWallet, detectWallet, disconnectWallet, getProvider } from './lib/wallet'
import { TokenDetail } from './components/TokenDetail'
import { AiAnalyst } from './components/AiAnalyst'
import { AgedSlice } from './components/AgedSlice'
import { RiskBadge } from './components/RiskPanel'
import { quickRisk } from './lib/risk'

type Tab = 'feed' | 'aged' | 'watchlist' | 'how' | 'analyst'
type SortKey = 'newest' | 'volume' | 'liquidity' | 'change1h'

const POLL_MS = 30_000

export default function App() {
  const [tab, setTab] = useState<Tab>('feed')
  const [pools, setPools] = useState<Pool[]>([])
  const [tokens, setTokens] = useState<Map<string, IncludedToken>>(new Map())
  const [selected, setSelected] = useState<string | null>(null)
  // Last-seen snapshot of the selected pool. The feed refreshes every 30s
  // and a token can age out of the newest 40 — without this, the detail
  // panel would vanish mid-read (caught by the SLAY video re-record, 7 Dec).
  // The snapshot keeps the panel open on slightly stale pool data; the
  // detail's own token info and chart still load live by address.
  const [selectedPoolSnap, setSelectedPoolSnap] = useState<Pool | null>(null)
  const [loading, setLoading] = useState(true)
  const [feedError, setFeedError] = useState('')
  const [lastUpdated, setLastUpdated] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [minLiq, setMinLiq] = useState(0)
  const [minVol, setMinVol] = useState(0)
  const [bandFilter, setBandFilter] = useState<'all' | 'Low' | 'Moderate' | 'High' | 'Extreme'>('all')
  const [sort, setSort] = useState<SortKey>('newest')
  const [watchlist, setWatchlist] = useState<WatchedToken[]>(() => loadWatchlist())
  const [alerts, setAlerts] = useState<AlertEvent[]>(() => loadAlerts())
  const [wallet, setWallet] = useState<string | null>(null)
  const [walletMsg, setWalletMsg] = useState<string | null>(null)
  const [walletNote, setWalletNote] = useState<string | null>(null)
  const [toasts, setToasts] = useState<AlertEvent[]>([])
  const [livePrices, setLivePrices] = useState<Map<string, { price: number | null; vol24: number | null }>>(new Map())
  const [notifState, setNotifState] = useState<string>(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported')
  const alertStateRef = useRef<Map<string, { above: boolean; below: boolean; vol: boolean }>>(new Map())

  // ---- Live feed poll ------------------------------------------------------
  const refreshFeed = useCallback(async () => {
    try {
      // Two pages, staggered by the rate-limited queue (2s apart by design).
      const [p1, p2] = await Promise.all([fetchNewPools(1), fetchNewPools(2)])
      const byAddr = new Map<string, Pool>()
      for (const p of [...p1.pools, ...p2.pools]) byAddr.set(p.attributes.address, p)
      const mergedTokens = new Map<string, IncludedToken>([...p1.tokens, ...p2.tokens])
      setPools((prev) => {
        const next = [...byAddr.values()].sort(
          (x, y) => new Date(y.attributes.pool_created_at).getTime() - new Date(x.attributes.pool_created_at).getTime(),
        )
        // Keep previously seen pools that fell off page 2 for one cycle so the
        // list doesn't flicker; cap at 80.
        const seen = new Set(next.map((p) => p.attributes.address))
        const kept = prev.filter((p) => !seen.has(p.attributes.address)).slice(0, 20)
        return [...next, ...kept].slice(0, 80)
      })
      setTokens((prev) => new Map([...prev, ...mergedTokens]))
      setLastUpdated(Date.now())
      setFeedError('')
    } catch (e: unknown) {
      setFeedError(e instanceof Error ? e.message : 'Feed failed to load.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refreshFeed()
    const id = setInterval(refreshFeed, POLL_MS)
    return () => clearInterval(id)
  }, [refreshFeed])

  // ---- Wallet connect (READ-ONLY) -----------------------------------------
  // Connect handshake only: no signature is ever requested, no transaction
  // is ever sent, no funds move. The address is used ONLY as the localStorage
  // key for this wallet's watchlist/alerts — it is never logged, never sent
  // anywhere, and shown in the UI only truncated (first 4 … last 4).
  // Guest data is never deleted: first connect copies the guest watchlist
  // into the wallet's list (guest list kept); disconnect switches back.
  const adoptWallet = useCallback((addr: string, announceMigration: boolean) => {
    const guest = loadWatchlist(null)
    const mine = loadWatchlist(addr)
    let list = mine
    if (mine.length === 0 && guest.length > 0) {
      saveWatchlist(guest, addr)
      list = guest
      if (announceMigration) {
        setWalletNote(
          `Guest watchlist (${guest.length} token${guest.length === 1 ? '' : 's'}) copied to this wallet — your guest list is kept.`,
        )
      }
    }
    setWallet(addr)
    setWatchlist(list)
    setAlerts(loadAlerts(addr))
    saveLastWallet(addr)
    setWalletMsg(null)
  }, [])

  const dropWallet = useCallback(() => {
    saveLastWallet(null)
    setWallet(null)
    setWatchlist(loadWatchlist(null))
    setAlerts(loadAlerts(null))
    setWalletNote(null)
  }, [])

  const handleConnect = useCallback(async () => {
    setWalletMsg(null)
    setWalletNote(null)
    if (!detectWallet()) {
      setWalletMsg(
        'No wallet detected — install Phantom to connect. Your guest watchlist still works without a wallet.',
      )
      return
    }
    try {
      const addr = await connectWallet()
      adoptWallet(addr, true)
    } catch (e: unknown) {
      // User rejected the prompt in their wallet, or the wallet errored.
      // Show the honest reason; nothing is faked as connected.
      setWalletMsg(e instanceof Error ? e.message : 'Wallet connection failed.')
    }
  }, [adoptWallet])

  const handleDisconnect = useCallback(async () => {
    await disconnectWallet()
    dropWallet()
  }, [dropWallet])

  // Silent reconnect on load, only if this site was approved before
  // (onlyIfTrusted never pops a prompt). If it fails, stay a guest.
  useEffect(() => {
    const last = loadLastWallet()
    if (!last || !detectWallet()) return
    let cancelled = false
    connectWallet({ onlyIfTrusted: true })
      .then((addr) => {
        if (!cancelled) adoptWallet(addr, false)
      })
      .catch(() => {
        saveLastWallet(null)
      })
    return () => {
      cancelled = true
    }
  }, [adoptWallet])

  // Follow wallet-side account switches (incl. connecting from the wallet
  // extension itself). A null account means the user disconnected there.
  useEffect(() => {
    const p = getProvider()
    if (!p) return
    const onChange = (pk: { toString(): string } | null) => {
      if (!pk) dropWallet()
      else adoptWallet(pk.toString(), false)
    }
    p.on('accountChanged', onChange)
    return () => {
      p.off?.('accountChanged', onChange)
    }
  }, [adoptWallet, dropWallet])

  // ---- Watchlist persistence (keyed by connected wallet, else guest) -------
  useEffect(() => saveWatchlist(watchlist, wallet), [watchlist, wallet])
  useEffect(() => saveAlerts(alerts, wallet), [alerts, wallet])

  // ---- Alert poll: one batched multi-token call every 30s ------------------
  useEffect(() => {
    if (watchlist.length === 0) return
    const check = async () => {
      try {
        const addrs = watchlist.map((w) => w.tokenAddress)
        const rows = await fetchTokensMulti(addrs)
        const prices = new Map<string, { price: number | null; vol24: number | null }>()
        const fired: AlertEvent[] = []
        for (const r of rows) {
          const price = r.price_usd === null ? null : Number(r.price_usd)
          const vol24 = Number(r.volume_usd?.h24 ?? NaN)
          prices.set(r.address, { price, vol24: Number.isFinite(vol24) ? vol24 : null })
          const w = watchlist.find((x) => x.tokenAddress === r.address)
          if (!w) continue
          const prev = alertStateRef.current.get(r.address) ?? { above: false, below: false, vol: false }
          const next = { ...prev }
          if (w.alertPriceAbove != null && price !== null) {
            const hit = price >= w.alertPriceAbove
            if (hit && !prev.above) {
              fired.push({
                id: `${r.address}-above-${Date.now()}`,
                at: Date.now(),
                symbol: w.symbol,
                tokenAddress: r.address,
                message: `${w.symbol} rose above $${w.alertPriceAbove} (now ${fmtPrice(price)})`,
                kind: 'price',
              })
            }
            next.above = hit
          }
          if (w.alertPriceBelow != null && price !== null) {
            const hit = price <= w.alertPriceBelow
            if (hit && !prev.below) {
              fired.push({
                id: `${r.address}-below-${Date.now()}`,
                at: Date.now(),
                symbol: w.symbol,
                tokenAddress: r.address,
                message: `${w.symbol} fell below $${w.alertPriceBelow} (now ${fmtPrice(price)})`,
                kind: 'price',
              })
            }
            next.below = hit
          }
          if (w.alertVolumeH24Above != null && prices.get(r.address)?.vol24 !== null) {
            const v = prices.get(r.address)?.vol24 as number
            const hit = v >= w.alertVolumeH24Above
            if (hit && !prev.vol) {
              fired.push({
                id: `${r.address}-vol-${Date.now()}`,
                at: Date.now(),
                symbol: w.symbol,
                tokenAddress: r.address,
                message: `${w.symbol} 24h volume passed $${w.alertVolumeH24Above.toLocaleString()} (now ${fmtUsd(v)})`,
                kind: 'volume',
              })
            }
            next.vol = hit
          }
          alertStateRef.current.set(r.address, next)
        }
        setLivePrices(prices)
        if (fired.length > 0) {
          setAlerts((prev) => [...fired, ...prev].slice(0, 50))
          setToasts((prev) => [...fired, ...prev].slice(0, 3))
          if (notifState === 'granted') {
            for (const f of fired) {
              try {
                new Notification('Tailwatch alert', { body: f.message })
              } catch {
                /* notifications blocked — in-tab banner still shows */
              }
            }
          }
        }
      } catch {
        /* alert poll failure is non-fatal; the next 30s cycle retries */
      }
    }
    check()
    const id = setInterval(check, POLL_MS)
    return () => clearInterval(id)
  }, [watchlist, notifState])

  // ---- Derived feed ---------------------------------------------------------
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = pools.filter((p) => {
      const t = tokens.get(baseTokenAddress(p))
      const name = (t?.attributes.name ?? p.attributes.name).toLowerCase()
      const sym = (t?.attributes.symbol ?? '').toLowerCase()
      if (q && !name.includes(q) && !sym.includes(q) && !baseTokenAddress(p).toLowerCase().includes(q)) return false
      const liq = Number(p.attributes.reserve_in_usd ?? 0)
      const vol = Number(p.attributes.volume_usd.h24 ?? 0)
      if (liq < minLiq || vol < minVol) return false
      if (bandFilter !== 'all' && quickRisk(p).band !== bandFilter) return false
      return true
    })
    const by = {
      newest: (x: Pool, y: Pool) =>
        new Date(y.attributes.pool_created_at).getTime() - new Date(x.attributes.pool_created_at).getTime(),
      volume: (x: Pool, y: Pool) => Number(y.attributes.volume_usd.h24) - Number(x.attributes.volume_usd.h24),
      liquidity: (x: Pool, y: Pool) => Number(y.attributes.reserve_in_usd ?? 0) - Number(x.attributes.reserve_in_usd ?? 0),
      change1h: (x: Pool, y: Pool) =>
        Number(y.attributes.price_change_percentage.h1) - Number(x.attributes.price_change_percentage.h1),
    }[sort]
    return [...list].sort(by)
  }, [pools, tokens, search, minLiq, minVol, bandFilter, sort])

  // Keep the selected pool's snapshot fresh while it is in the feed, so the
  // detail panel survives the token ageing out of the newest 40.
  useEffect(() => {
    if (!selected) {
      setSelectedPoolSnap(null)
      return
    }
    const p = pools.find((x) => x.attributes.address === selected)
    if (p) setSelectedPoolSnap(p)
  }, [selected, pools])

  const selectedPool = selected
    ? pools.find((p) => p.attributes.address === selected) ?? selectedPoolSnap
    : null
  const selectedToken = selectedPool ? tokens.get(baseTokenAddress(selectedPool)) ?? null : null
  const watchedSelected = selectedPool
    ? watchlist.find((w) => w.tokenAddress === baseTokenAddress(selectedPool)) ?? null
    : null

  const newestAge = pools.length ? fmtAge(pools[0].attributes.pool_created_at) : '—'
  const extremeCount = pools.filter((p) => quickRisk(p).band === 'Extreme').length

  // ---- Watchlist actions ----------------------------------------------------
  const toggleWatch = useCallback(
    (pool: Pool, token: IncludedToken | null) => {
      const addr = baseTokenAddress(pool)
      setWatchlist((prev) => {
        if (prev.some((w) => w.tokenAddress === addr)) {
          return prev.filter((w) => w.tokenAddress !== addr)
        }
        const price = Number(pool.attributes.base_token_price_usd ?? NaN)
        return [
          {
            poolAddress: pool.attributes.address,
            tokenAddress: addr,
            name: token?.attributes.name ?? pool.attributes.name.split(' / ')[0],
            symbol: token?.attributes.symbol ?? '',
            imageUrl: token?.attributes.image_url ?? null,
            priceUsdAtAdd: Number.isFinite(price) ? price : null,
            addedAt: Date.now(),
            alertPriceAbove: null,
            alertPriceBelow: null,
            alertVolumeH24Above: null,
          },
          ...prev,
        ]
      })
    },
    [],
  )

  const saveAlert = useCallback((tokenAddress: string, patch: Partial<WatchedToken>) => {
    setWatchlist((prev) => prev.map((w) => (w.tokenAddress === tokenAddress ? { ...w, ...patch } : w)))
  }, [])

  const enableNotifications = async () => {
    if (typeof Notification === 'undefined') return
    const perm = await Notification.requestPermission()
    setNotifState(perm)
  }

  // ---- Render ---------------------------------------------------------------
  return (
    <div className="min-h-screen bg-ink text-txt">
      <header className="sticky top-0 z-20 border-b border-line bg-ink/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-lime font-mono text-lg font-bold text-ink">
              ◉
            </span>
            <div>
              <div className="text-lg font-extrabold leading-none tracking-tight">
                TAILWATCH
              </div>
              <div className="text-[11px] text-dim">Solana new-token radar · rug-risk scanner</div>
            </div>
          </div>
          <div className="ml-auto flex items-center gap-2 text-xs">
            <span className="flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 font-semibold">
              <span className={`h-2 w-2 rounded-full ${feedError ? 'bg-rose-500' : 'animate-pulse bg-emerald-400'}`} />
              {feedError ? 'Feed paused' : 'LIVE'}
            </span>
            <span className="hidden rounded-full border border-line bg-panel px-2.5 py-1 text-mut sm:inline">
              {pools.length} pools · newest {newestAge} · {extremeCount} extreme-risk
            </span>
            <span className="hidden rounded-full border border-line bg-panel px-2.5 py-1 text-mut md:inline">
              Updated {lastUpdated ? new Date(lastUpdated).toLocaleTimeString() : '—'} · every 30s
            </span>
            {wallet ? (
              <span className="flex items-center gap-1.5">
                <span
                  className="rounded-full border border-lime/60 bg-lime/10 px-2.5 py-1 font-mono font-semibold text-lime"
                  title="Connected wallet — read-only. No signing, no transactions, no funds move."
                >
                  {shortAddr(wallet)}
                </span>
                <button
                  onClick={handleDisconnect}
                  className="rounded-full border border-line bg-panel px-2.5 py-1 font-semibold text-mut hover:text-txt"
                  title="Disconnect wallet — switches back to the guest watchlist"
                >
                  Disconnect
                </button>
              </span>
            ) : (
              <button
                onClick={handleConnect}
                className="rounded-full border border-lime/60 bg-lime/10 px-2.5 py-1 font-semibold text-lime hover:bg-lime/20"
                title="Connect a wallet (read-only) — scopes your watchlist to that wallet. No signing, no transactions."
              >
                Connect wallet
              </button>
            )}
          </div>
        </div>
        <nav className="mx-auto flex max-w-7xl gap-1 px-4 pb-2">
          {(
            [
              ['feed', 'Live feed'],
              ['aged', 'Aged 24–72h'],
              ['analyst', 'AI Analyst ✦'],
              ['watchlist', `Watchlist (${watchlist.length})`],
              ['how', 'How the score works'],
            ] as [Tab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                tab === k ? 'bg-lime text-ink' : 'text-mut hover:bg-panel2 hover:text-txt'
              }`}
            >
              {label}
            </button>
          ))}
          <span className="ml-auto self-center text-[11px] text-dim">Data by CoinGecko API</span>
        </nav>
      </header>

      {walletMsg && (
        <div className="mx-auto max-w-7xl px-4 pt-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm">
            <span>{walletMsg}</span>
            <button
              className="shrink-0 text-mut hover:text-txt"
              onClick={() => setWalletMsg(null)}
              aria-label="Dismiss wallet message"
            >
              ✕
            </button>
          </div>
        </div>
      )}
      {walletNote && (
        <div className="mx-auto max-w-7xl px-4 pt-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/50 bg-emerald-500/10 px-4 py-2.5 text-sm">
            <span>{walletNote}</span>
            <button
              className="shrink-0 text-mut hover:text-txt"
              onClick={() => setWalletNote(null)}
              aria-label="Dismiss wallet note"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="mx-auto max-w-7xl px-4 pt-3">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm"
            >
              <span>
                <strong className="text-amber-300">Alert:</strong> {t.message}
              </span>
              <button
                className="shrink-0 text-mut hover:text-txt"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                aria-label="Dismiss alert"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <main className="mx-auto max-w-7xl px-4 py-4">
        {tab === 'how' && <HowItWorks />}
        {tab === 'analyst' && (
          <AiAnalyst
            pools={pools}
            tokens={tokens}
            onOpenToken={(addr) => {
              const p = pools.find((x) => baseTokenAddress(x) === addr)
              if (p) {
                setSelected(p.attributes.address)
                setTab('feed')
              }
            }}
          />
        )}
        {tab === 'watchlist' && (
          <WatchlistTab
            watchlist={watchlist}
            alerts={alerts}
            wallet={wallet}
            livePrices={livePrices}
            pools={pools}
            tokens={tokens}
            notifState={notifState}
            onToggleWatch={toggleWatch}
            onGoFeed={() => setTab('feed')}
            onEnableNotifications={enableNotifications}
            onRemove={(addr) => setWatchlist((prev) => prev.filter((w) => w.tokenAddress !== addr))}
            onOpen={(addr) => {
              const p = pools.find((x) => baseTokenAddress(x) === addr)
              if (p) {
                setSelected(p.attributes.address)
                setTab('feed')
              }
            }}
          />
        )}
        {tab === 'aged' && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <AgedSlice
              watchedAddrs={new Set(watchlist.map((w) => w.tokenAddress))}
              selectedAddr={selected}
              onOpen={(pool) => {
                setSelectedPoolSnap(pool)
                setSelected(pool.attributes.address)
              }}
              onToggleWatch={toggleWatch}
              onTokens={(incoming) =>
                setTokens((prev) => new Map([...prev, ...incoming]))
              }
            />
            <section className="lg:sticky lg:top-[118px] lg:max-h-[calc(100vh-140px)] lg:self-start lg:overflow-y-auto lg:pr-1">
              {selectedPool ? (
                <TokenDetail
                  pool={selectedPool}
                  token={selectedToken}
                  watched={watchedSelected}
                  onToggleWatch={toggleWatch}
                  onSaveAlert={saveAlert}
                  onClose={() => setSelected(null)}
                />
              ) : (
                <div className="rounded-xl border border-dashed border-line2 bg-panel p-6 text-center">
                  <div className="text-2xl">◉</div>
                  <p className="mt-2 font-semibold text-txt">Survivors, not launches</p>
                  <p className="mx-auto mt-1 max-w-sm text-sm text-mut">
                    Pick a pool that is still trading a day later to see its
                    full 9-factor score, holder concentration and chart. A
                    pool can survive a day and still be a bad idea — the
                    detail panel shows why either way.
                  </p>
                  <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API</p>
                </div>
              )}
            </section>
          </div>
        )}
        {tab === 'feed' && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <section>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, symbol or mint address…"
                  className="min-w-[220px] flex-1 rounded-lg border border-line bg-panel px-3 py-2 text-sm text-txt outline-none placeholder:text-dim focus:border-lime"
                />
                <select
                  value={minLiq}
                  onChange={(e) => setMinLiq(Number(e.target.value))}
                  className="rounded-lg border border-line bg-panel px-2 py-2 text-sm text-txt outline-none"
                  aria-label="Minimum liquidity"
                >
                  <option value={0}>Any liquidity</option>
                  <option value={1000}>Liq ≥ $1K</option>
                  <option value={10000}>Liq ≥ $10K</option>
                  <option value={50000}>Liq ≥ $50K</option>
                </select>
                <select
                  value={minVol}
                  onChange={(e) => setMinVol(Number(e.target.value))}
                  className="rounded-lg border border-line bg-panel px-2 py-2 text-sm text-txt outline-none"
                  aria-label="Minimum 24h volume"
                >
                  <option value={0}>Any volume</option>
                  <option value={1000}>Vol ≥ $1K</option>
                  <option value={10000}>Vol ≥ $10K</option>
                  <option value={100000}>Vol ≥ $100K</option>
                </select>
                <select
                  value={bandFilter}
                  onChange={(e) => setBandFilter(e.target.value as typeof bandFilter)}
                  className="rounded-lg border border-line bg-panel px-2 py-2 text-sm text-txt outline-none"
                  aria-label="Risk filter"
                >
                  <option value="all">All risk levels</option>
                  <option value="Low">Low only</option>
                  <option value="Moderate">Moderate only</option>
                  <option value="High">High only</option>
                  <option value="Extreme">Extreme only</option>
                </select>
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as SortKey)}
                  className="rounded-lg border border-line bg-panel px-2 py-2 text-sm text-txt outline-none"
                  aria-label="Sort"
                >
                  <option value="newest">Newest first</option>
                  <option value="volume">Top volume 24h</option>
                  <option value="liquidity">Top liquidity</option>
                  <option value="change1h">Top 1h gainers</option>
                </select>
              </div>

              {feedError && (
                <div className="mb-3 rounded-xl border border-rose-500/50 bg-rose-500/10 px-4 py-3 text-sm">
                  <strong className="text-rose-300">Feed error:</strong> {feedError}{' '}
                  <button className="font-semibold underline" onClick={refreshFeed}>
                    Retry now
                  </button>{' '}
                  — the feed retries automatically every 30 seconds.
                </div>
              )}
              {loading && pools.length === 0 && (
                <div className="rounded-xl border border-line bg-panel p-6 text-center text-sm text-mut">
                  Connecting to CoinGecko… fetching the newest Solana pools.
                </div>
              )}
              {!loading && filtered.length === 0 && (
                <div className="rounded-xl border border-line bg-panel p-6 text-center text-sm text-mut">
                  No tokens match these filters. Try clearing the search or lowering the minimums.
                </div>
              )}

              <div className="space-y-2">
                {filtered.map((p) => {
                  const t = tokens.get(baseTokenAddress(p))
                  const a = p.attributes
                  const q = quickRisk(p)
                  const isSel = selected === p.attributes.address
                  const watched = watchlist.some((w) => w.tokenAddress === baseTokenAddress(p))
                  const ch5 = Number(a.price_change_percentage.m5)
                  const ch1 = Number(a.price_change_percentage.h1)
                  return (
                    <button
                      key={p.attributes.address}
                      onClick={() => setSelected(p.attributes.address)}
                      className={`w-full rounded-xl border p-3 text-left transition-colors ${
                        isSel ? 'border-lime bg-panel2' : 'border-line bg-panel hover:border-line2'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        {t?.attributes.image_url ? (
                          <img
                            src={t.attributes.image_url}
                            alt=""
                            className="h-9 w-9 shrink-0 rounded-full border border-line bg-panel2 object-cover"
                            loading="lazy"
                            onError={(e) => {
                              ;(e.target as HTMLImageElement).style.display = 'none'
                            }}
                          />
                        ) : (
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-panel2 font-mono text-sm font-bold text-lime">
                            {(t?.attributes.symbol ?? a.name).slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-bold text-txt">
                              {t?.attributes.name ?? a.name.split(' / ')[0]}
                            </span>
                            <span className="shrink-0 text-xs text-mut">
                              {t?.attributes.symbol ?? ''}
                            </span>
                            {watched && <span className="shrink-0 text-xs text-amber-300">★</span>}
                          </div>
                          <div className="font-mono text-[11px] text-dim">
                            {fmtAge(a.pool_created_at)} · {dexName(p)} · {shortAddr(baseTokenAddress(p))}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-sm font-semibold text-txt">
                            {fmtPrice(a.base_token_price_usd)}
                          </div>
                          <div className="font-mono text-[11px] text-mut">
                            Liq {fmtUsd(a.reserve_in_usd)} · Vol {fmtUsd(a.volume_usd.h24)}
                          </div>
                        </div>
                        <div className="hidden w-[74px] shrink-0 text-right font-mono text-xs sm:block">
                          <div className={ch5 >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                            5m {fmtPct(ch5)}
                          </div>
                          <div className={ch1 >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                            1h {fmtPct(ch1)}
                          </div>
                        </div>
                        <div className="shrink-0" title="Quick risk — pool data only (LP lock, liquidity, age). Open the token for the full 9-factor score.">
                          <RiskBadge score={q.score} band={q.band} />
                          <div className="mt-0.5 text-center text-[10px] text-dim">quick</div>
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
              <p className="mt-3 text-[11px] text-dim">
                Data by CoinGecko API · New pools from GeckoTerminal, newest first, auto-refresh
                every 30s. “Quick” risk uses pool data only — open a token for the full 9-factor
                score.
              </p>
            </section>

            {/* Detail column: sticky AND internally scrollable. It used to be
                sticky-only, which pinned a ~1500px panel in a ~680px viewport
                slot — the on-chain check, factor list and copy button below
                the fold were unreachable on desktop (caught by the demo
                re-record, 3 Dec). max-h + overflow-y-auto keeps it pinned
                while letting the user scroll the whole panel. */}
            <section className="lg:sticky lg:top-[118px] lg:max-h-[calc(100vh-140px)] lg:self-start lg:overflow-y-auto lg:pr-1">
              {selectedPool ? (
                <TokenDetail
                  pool={selectedPool}
                  token={selectedToken}
                  watched={watchedSelected}
                  onToggleWatch={toggleWatch}
                  onSaveAlert={saveAlert}
                  onClose={() => setSelected(null)}
                />
              ) : (
                <div className="rounded-xl border border-dashed border-line2 bg-panel p-6 text-center">
                  <div className="text-2xl">◉</div>
                  <p className="mt-2 font-semibold text-txt">Pick a token from the feed</p>
                  <p className="mx-auto mt-1 max-w-sm text-sm text-mut">
                    Click any new pool to see its price chart, the full transparent
                    risk breakdown — every factor, every point — and set watchlist alerts.
                  </p>
                  <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API</p>
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-4 text-xs text-dim">
          <span>
            <strong className="text-mut">Tailwatch</strong> — Solana Long Tail hackathon
            (Superteam × CoinGecko), Analytics track.
          </span>
          <span>Data by CoinGecko API · GeckoTerminal onchain data, keyless.</span>
          <span>Wallet connect is optional and read-only — no signing, no transactions, no funds move through this app.</span>
          <span className="ml-auto">Risk scores are a screening aid, not investment advice.</span>
        </div>
      </footer>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Watchlist tab
// ---------------------------------------------------------------------------
function WatchlistTab({
  watchlist,
  alerts,
  wallet,
  livePrices,
  pools,
  tokens,
  notifState,
  onEnableNotifications,
  onRemove,
  onOpen,
  onToggleWatch,
  onGoFeed,
}: {
  watchlist: WatchedToken[]
  alerts: AlertEvent[]
  wallet: string | null
  livePrices: Map<string, { price: number | null; vol24: number | null }>
  pools: Pool[]
  tokens: Map<string, IncludedToken>
  notifState: string
  onEnableNotifications: () => void
  onRemove: (addr: string) => void
  onOpen: (addr: string) => void
  onToggleWatch: (pool: Pool, token: IncludedToken | null) => void
  onGoFeed: () => void
}) {
  const armed = watchlist.reduce(
    (n, w) =>
      n +
      (w.alertPriceAbove != null ? 1 : 0) +
      (w.alertPriceBelow != null ? 1 : 0) +
      (w.alertVolumeH24Above != null ? 1 : 0),
    0,
  )
  const lastAlert = alerts[0] ?? null
  // When the list is short the page used to end in a big empty half. Fill
  // it with the only thing that belongs there: the strongest pools in the
  // live feed right now, one click from being watched.
  const suggestions =
    watchlist.length <= 3
      ? [...pools]
          .filter((p) => !watchlist.some((w) => w.tokenAddress === baseTokenAddress(p)))
          .sort(
            (x, y) =>
              Number(y.attributes.reserve_in_usd ?? 0) -
              Number(x.attributes.reserve_in_usd ?? 0),
          )
          .slice(0, 5)
      : []
  return (
    <div className="space-y-4">
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="rounded-xl border border-line bg-panel p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-bold text-txt">Your watchlist ({watchlist.length})</h2>
          {notifState !== 'granted' && watchlist.length > 0 && (
            <button
              onClick={onEnableNotifications}
              className="rounded-lg border border-line bg-panel2 px-3 py-1.5 text-xs font-semibold text-txt hover:border-lime"
            >
              Enable browser notifications
            </button>
          )}
          {notifState === 'granted' && <span className="text-xs text-emerald-300">Notifications on</span>}
        </div>
        <p className="mt-1 text-xs text-mut">
          {wallet ? (
            <>
              Stored only in this browser (localStorage), scoped to your connected wallet{' '}
              <span className="font-mono text-txt">{shortAddr(wallet)}</span>. Disconnect to
              switch back to the guest watchlist — nothing is deleted. Alerts poll every 30s
              while this tab is open — in-tab banners, plus a browser notification if you
              enabled it. There is no push and no server.
            </>
          ) : (
            <>
              Stored only in this browser (localStorage) as a guest list. Connect a wallet in
              the header to keep a separate watchlist per wallet — your guest list is kept and
              copied to the wallet on first connect. Alerts poll every 30s while this tab is
              open — in-tab banners, plus a browser notification if you enabled it. There is no
              push and no server.
            </>
          )}
        </p>
        {watchlist.length === 0 && (
          <p className="mt-4 rounded-lg border border-dashed border-line2 p-4 text-center text-sm text-mut">
            Nothing watched yet. Open a token in the live feed and tap “Add to watchlist”.
          </p>
        )}
        <div className="mt-3 space-y-2">
          {watchlist.map((w) => {
            const live = livePrices.get(w.tokenAddress)
            const inFeed = pools.some((p) => baseTokenAddress(p) === w.tokenAddress)
            const change =
              live?.price != null && w.priceUsdAtAdd
                ? ((live.price - w.priceUsdAtAdd) / w.priceUsdAtAdd) * 100
                : null
            return (
              <div key={w.tokenAddress} className="rounded-lg border border-line bg-panel2 p-3">
                <div className="flex items-center gap-3">
                  <button onClick={() => onOpen(w.tokenAddress)} className="min-w-0 flex-1 text-left">
                    <div className="truncate text-sm font-bold text-txt">
                      {w.name} <span className="font-normal text-mut">· {w.symbol}</span>
                    </div>
                    <div className="font-mono text-[11px] text-dim">
                      added {new Date(w.addedAt).toLocaleString()} · {inFeed ? 'still in live feed' : 'no longer in the newest 80 pools'}
                    </div>
                  </button>
                  <div className="shrink-0 text-right">
                    <div className="font-mono text-sm font-semibold text-txt">
                      {live?.price != null ? fmtPrice(live.price) : '—'}
                    </div>
                    <div className={`font-mono text-[11px] ${change != null && change >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {change != null ? `since watch ${fmtPct(change)}` : `at watch ${fmtPrice(w.priceUsdAtAdd)}`}
                    </div>
                  </div>
                  <button
                    onClick={() => onRemove(w.tokenAddress)}
                    className="shrink-0 rounded-lg border border-line px-2 py-1 text-xs text-mut hover:text-rose-300"
                  >
                    Remove
                  </button>
                </div>
                <div className="mt-1.5 text-[11px] text-mut">
                  Alerts:{' '}
                  {[
                    w.alertPriceAbove != null ? `price ≥ $${w.alertPriceAbove}` : null,
                    w.alertPriceBelow != null ? `price ≤ $${w.alertPriceBelow}` : null,
                    w.alertVolumeH24Above != null ? `24h vol ≥ $${w.alertVolumeH24Above.toLocaleString()}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'none set — open the token to add thresholds'}
                </div>
              </div>
            )
          })}
        </div>
        <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API</p>
      </section>

      <section className="rounded-xl border border-line bg-panel p-4">
        <h2 className="font-bold text-txt">Alert history</h2>
        <p className="mt-1 text-xs text-mut">
          Every alert this browser has fired, newest first. Alerts fire once per crossing —
          they re-arm only after the price or volume moves back across the threshold.
        </p>
        {alerts.length === 0 && (
          <p className="mt-4 rounded-lg border border-dashed border-line2 p-4 text-center text-sm text-mut">
            No alerts fired yet.
          </p>
        )}
        <div className="mt-3 space-y-2">
          {alerts.map((a) => (
            <div key={a.id} className="rounded-lg border border-line bg-panel2 px-3 py-2 text-sm">
              <div className="flex justify-between gap-2">
                <span className="font-semibold text-amber-300">{a.symbol}</span>
                <span className="font-mono text-[11px] text-dim">{new Date(a.at).toLocaleString()}</span>
              </div>
              <div className="mt-0.5 text-mut">{a.message}</div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API</p>
      </section>
    </div>

    <section className="rounded-xl border border-line bg-panel p-4">
      <h2 className="font-bold text-txt">How alerts actually work here</h2>
      <div className="mt-3 grid gap-3 text-sm text-mut sm:grid-cols-3">
        <div className="rounded-lg border border-line bg-panel2 p-3">
          <div className="font-mono text-xs font-bold text-lime">1 · Set a line</div>
          <p className="mt-1">
            Open any watched token and set a price above, a price below, or a
            24h-volume line. {armed > 0
              ? `You have ${armed} line${armed === 1 ? '' : 's'} set right now.`
              : 'None of your tokens has a line set yet — without one, nothing can fire.'}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-panel2 p-3">
          <div className="font-mono text-xs font-bold text-lime">2 · We check every 30s</div>
          <p className="mt-1">
            While this tab is open, one batched CoinGecko call re-prices your
            whole list. Close the tab and checking stops — there is no server
            watching for you, and we would rather say that plainly.
          </p>
        </div>
        <div className="rounded-lg border border-line bg-panel2 p-3">
          <div className="font-mono text-xs font-bold text-lime">3 · One ping per crossing</div>
          <p className="mt-1">
            Crossing a line fires once{notifState === 'granted' ? ', as a banner and a browser notification' : ' as a banner here'}
            , then re-arms only after the price moves back across.{' '}
            {lastAlert
              ? `Last one: ${lastAlert.message} (${new Date(lastAlert.at).toLocaleString()}).`
              : 'Nothing has fired yet.'}
          </p>
        </div>
      </div>
    </section>

    {watchlist.length <= 3 && (
      <section className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-bold text-txt">Deepest liquidity in the feed right now</h2>
          <button onClick={onGoFeed} className="text-xs font-semibold text-lime hover:underline">
            Open the live feed →
          </button>
        </div>
        <p className="mt-1 text-xs text-mut">
          {watchlist.length === 0
            ? 'Your list is empty, so start here: these are the new pools with the most money actually in them. Watch one, set a line, and the alerts above have something to do.'
            : 'Room for a few more. Same idea — most liquidity first, quick score attached, one click to watch.'}
        </p>
        {suggestions.length === 0 && (
          <p className="mt-3 rounded-lg border border-dashed border-line2 p-4 text-center text-sm text-mut">
            The feed has not loaded yet — give it a few seconds, or open the
            live feed and pick from there.
          </p>
        )}
        <div className="mt-3 space-y-2">
          {suggestions.map((p) => {
            const t = tokens.get(baseTokenAddress(p)) ?? null
            const a = p.attributes
            const q = quickRisk(p)
            return (
              <div
                key={a.address}
                className="flex items-center gap-3 rounded-lg border border-line bg-panel2 p-3"
              >
                <button onClick={() => onOpen(baseTokenAddress(p))} className="min-w-0 flex-1 text-left">
                  <div className="truncate text-sm font-bold text-txt">
                    {t?.attributes.name ?? a.name.split(' / ')[0]}{' '}
                    <span className="font-normal text-mut">{t?.attributes.symbol ?? ''}</span>
                  </div>
                  <div className="font-mono text-[11px] text-dim">
                    {fmtAge(a.pool_created_at)} old · {dexName(p)} · Liq {fmtUsd(a.reserve_in_usd)} ·
                    Vol {fmtUsd(a.volume_usd.h24)}
                  </div>
                </button>
                <div className="shrink-0" title="Quick risk — pool data only. Open the token for the full 9-factor score.">
                  <RiskBadge score={q.score} band={q.band} />
                </div>
                <button
                  onClick={() => onToggleWatch(p, t)}
                  className="shrink-0 rounded-lg border border-lime/60 bg-lime/10 px-3 py-1.5 text-xs font-semibold text-lime hover:bg-lime/20"
                >
                  ☆ Watch
                </button>
              </div>
            )
          })}
        </div>
        <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API</p>
      </section>
    )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// "How the score works" — the weights, in the open, in the product itself.
// ---------------------------------------------------------------------------
function HowItWorks() {
  const rows: [string, string, string][] = [
    ['Mint authority still active', '+20', 'Dev can mint new supply at will. Revoked = 0.'],
    ['Freeze authority still active', '+15', 'Dev can freeze any holder\u2019s tokens. Revoked = 0.'],
    ['Honeypot flag', '+25', 'CoinGecko flags the token as a honeypot. Not flagged = 0.'],
    ['LP locked < 50% / 50–90% / ≥ 90%', '+15 / +8 / 0', 'Unlocked liquidity can be pulled (rug).'],
    ['Top-10 holders > 60% / 40–60% / 20–40% / < 20%', '+20 / +15 / +8 / 0', 'Concentrated supply can be dumped.'],
    ['Dev holding > 20% / 5–20% / < 5% / 0%', '+15 / +10 / +5 / 0', 'The deployer\u2019s own bag.'],
    ['Liquidity < $1K / $1–10K / $10–50K / ≥ $50K', '+12 / +10 / +5 / 0', 'Thin liquidity = easy price manipulation.'],
    ['Pool age < 1h / 1–24h / > 24h', '+6 / +3 / 0', 'Very new = unproven, not automatically a scam.'],
    ['CoinGecko trust score (gt_score) ≥ 50', '−5', 'A bonus only — never a penalty.'],
  ]
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <section className="rounded-xl border border-line bg-panel p-5">
        <h2 className="text-xl font-bold text-txt">How the risk score works</h2>
        <p className="mt-2 text-sm leading-relaxed text-mut">
          Every token gets a score from 0 to 100 — higher means riskier. The score is built from
          nine visible factors, and the detail panel shows each factor&apos;s raw value and its
          exact point contribution. There is no hidden model and no black box: if you disagree
          with a weight, you can see it and judge for yourself.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs uppercase tracking-wider text-dim">
                <th className="py-2 pr-3">Factor</th>
                <th className="py-2 pr-3">Points</th>
                <th className="py-2">Why it matters</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([f, p, w]) => (
                <tr key={f} className="border-b border-line/60 align-top">
                  <td className="py-2 pr-3 font-medium text-txt">{f}</td>
                  <td className="py-2 pr-3 font-mono text-lime">{p}</td>
                  <td className="py-2 text-mut">{w}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-4">
          {[
            ['0–24', 'Low', 'text-emerald-300'],
            ['25–49', 'Moderate', 'text-amber-300'],
            ['50–74', 'High', 'text-orange-300'],
            ['75–100', 'Extreme', 'text-rose-300'],
          ].map(([r, b, c]) => (
            <div key={b} className="rounded-lg border border-line bg-panel2 p-3 text-center">
              <div className="font-mono text-sm font-bold text-txt">{r}</div>
              <div className={`text-sm font-semibold ${c}`}>{b}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-line bg-panel p-5">
        <h3 className="font-bold text-txt">What “unknown” means</h3>
        <p className="mt-2 text-sm leading-relaxed text-mut">
          Some fields are empty for brand-new tokens: CoinGecko has no holder distribution yet,
          and some DEXes (notably Meteora) report no LP-lock figure. Tailwatch shows those as{' '}
          <strong className="text-txt">unknown</strong> and gives them <strong className="text-txt">0 points</strong> — never
          silently counted as bad, never faked. An unknown is a reason to look closer, not a
          verdict. The feed&apos;s “Quick” badge uses pool data only (LP lock, liquidity, age);
          the full 9-factor score appears once token info loads in the detail panel.
        </p>
      </section>

      <section className="rounded-xl border border-line bg-panel p-5">
        <h3 className="font-bold text-txt">Does the score work?</h3>
        <p className="mt-2 text-sm leading-relaxed text-mut">
          We ran the smallest honest test we could on 3 Dec 2026 (n = 60
          pools, method + raw data in the repo under{' '}
          <code className="font-mono text-txt">docs/backtest/</code>): 40
          fresh pools (2–11 minutes old) and 20 trending pools (8 hours–684
          days). Three findings. First, the classic rug factors are absent
          at birth in today&apos;s long tail — <strong className="text-txt">0 of
          60 pools</strong> had an active mint authority, an active freeze
          authority, or a honeypot flag — so the score in practice runs on
          LP lock, holders, dev holding, liquidity, age and gt_score, and
          for a minutes-old token the operative signal is the{' '}
          <strong className="text-txt">Inconclusive</strong> verdict, not the
          number. Second, same-day validation is impossible for fresh pools
          (0 of 40 had a price fate yet — 1–2 candles), and the trending
          slice held only survivors (median 24h change +7.3%, 0 of 20
          collapsed). Third, an extension the same day scored all of
          trending pages 1–10 (n = 146): the High band exists — 5 High
          scorers, all old established tokens whose mint and freeze are
          active by design (a stablecoin is supposed to keep control) —
          and the score does not predict 24h returns (Spearman 0.00,
          n = 146). High means the issuer retains control, not that a
          token is a rug; catastrophic outcomes are too rare among
          trending survivors to validate (2 of 146 collapsed). Re-running
          the scripts re-scores the same pools; in 7 days the fresh
          pools&apos; fate data will exist. Fourth, the same evening the
          CoinGecko Analyst key arrived and unlocked the aged slice the
          free plan blocks (new_pools pages past 10; the top_holders
          endpoint): n = 150 pools about 24 hours old, pages 2,595–2,618.
          The full score separated 24h returns there — Low pools held
          roughly flat (median −0.2%, n = 57) while Moderate pools fell a
          median −18.1% (n = 93), Spearman −0.28 — the first non-noise
          separation in any slice. But it did not separate collapse risk:
          21.1% of Low pools collapsed (≤ −90% in 24h) vs 17.2% of
          Moderate, and 28 of 150 collapsed overall. A Low band at a day
          old is not a safety verdict. The key itself is never in the
          app — it is used only by the offline validation scripts, and
          the app stays keyless. A stratified follow-up (30 pools at
          each of 24/36/48/60/72h, n = 122) found the validation window
          itself ends at about a day: at 36h and beyond, 90 of 92 pools
          show exactly 0.0% 24h change because they are dead — zero
          trades in 24 hours — so no return-based check is possible
          there. The score is built for the window where a token is
          still alive.
        </p>
      </section>

      <section className="rounded-xl border border-line bg-panel p-5">
        <h3 className="font-bold text-txt">Wallet connect — read-only</h3>
        <p className="mt-2 text-sm leading-relaxed text-mut">
          The “Connect wallet” button in the header connects a Phantom (or
          compatible) wallet for one purpose only: scoping your watchlist and
          alerts to that wallet, so each wallet you use keeps its own list in
          this browser. Connecting is a handshake — no signature is ever
          requested, no transaction is ever sent, and no funds can move
          through this app. Your guest watchlist is never deleted: on first
          connect it is copied to the wallet&apos;s list, and disconnecting
          switches back to it. If no wallet is installed, the button says so
          honestly instead of pretending to connect. The address is used only
          as a localStorage key and is never sent anywhere.
        </p>
      </section>

      <section className="rounded-xl border border-line bg-panel p-5">
        <h3 className="font-bold text-txt">Where the data comes from</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-mut">
          <li>Live feed: GeckoTerminal <code className="font-mono text-txt">new_pools</code> (Solana), pages 1–2, polled every 30s.</li>
          <li>Aged 24–72h tab: the same <code className="font-mono text-txt">new_pools</code> endpoint thousands of pages deep (a day-old pool sits around page 3,000), reached through the Analyst proxy because the keyless plan stops at page 10. The app probes a page, reads its real age, and rescales — launch rates drift, so the page number is never hardcoded.</li>
          <li>Risk fields: GeckoTerminal pool detail + token info (mint/freeze authority, honeypot flag, dev holding, holder distribution, gt_score, LP lock, launchpad/graduation).</li>
          <li>Chart: GeckoTerminal OHLCV candles (minute / hour / day).</li>
          <li>Watchlist alerts: one batched <code className="font-mono text-txt">tokens/multi</code> call (up to 30 tokens) per 30s poll — no push, no server, in-tab only.</li>
          <li>Everything is keyless and client-side. No API key exists in this app, and no signup is needed. Connecting a wallet is optional and read-only: it only scopes your watchlist and alerts to that wallet, in this browser — the address is never sent anywhere. No signature is ever requested and no transaction is ever sent.</li>
        </ul>
        <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API</p>
      </section>

      <section className="rounded-xl border border-line bg-panel p-5">
        <h3 className="font-bold text-txt">Honest limitations</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-mut">
          <li>Top-holder data is unavailable for minutes-old tokens — concentration risk is unknowable at birth.</li>
          <li>LP-lock is null on some DEXes; “unknown” is not “unlocked”.</li>
          <li>A low score does not mean a token is safe. Contracts, teams and markets change; this is a screening aid, not investment advice.</li>
        </ul>
      </section>
    </div>
  )
}
