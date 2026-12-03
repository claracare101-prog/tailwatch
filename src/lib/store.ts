// Watchlist + in-tab alerts — localStorage only, no account, no backend.
//
// Honest scope: alerts fire only while this tab is open (polling the
// keyless multi-token endpoint every 30s). There is no push, no server, and
// the UI says so. Notification permission is requested only when the user
// enables alerts, and the in-tab banner works regardless.
//
// Ownership: the lists are keyed by owner — `null` is the guest list, a
// wallet address scopes a separate list to that wallet. The guest list is
// never deleted: connecting a wallet copies it into the wallet's list on
// first connect (see App), and disconnecting switches back to the guest
// list. A wallet address is used ONLY as a localStorage key, never sent
// anywhere and never logged.

export interface WatchedToken {
  poolAddress: string
  tokenAddress: string
  name: string
  symbol: string
  imageUrl: string | null
  priceUsdAtAdd: number | null
  addedAt: number
  alertPriceAbove: number | null
  alertPriceBelow: number | null
  alertVolumeH24Above: number | null
}

export interface AlertEvent {
  id: string
  at: number
  symbol: string
  tokenAddress: string
  message: string
  kind: 'price' | 'volume'
}

const WATCH_KEY = 'tailwatch:watchlist:v1'
const ALERTS_KEY = 'tailwatch:alerts:v1'
const LAST_WALLET_KEY = 'tailwatch:last-wallet:v1'

export function watchlistKey(owner: string | null): string {
  return owner ? `tailwatch:watchlist:${owner}` : WATCH_KEY
}

export function alertsKey(owner: string | null): string {
  return owner ? `tailwatch:alerts:${owner}` : ALERTS_KEY
}

export function loadWatchlist(owner: string | null = null): WatchedToken[] {
  try {
    const raw = localStorage.getItem(watchlistKey(owner))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as WatchedToken[]) : []
  } catch {
    return []
  }
}

export function saveWatchlist(list: WatchedToken[], owner: string | null = null): void {
  try {
    localStorage.setItem(watchlistKey(owner), JSON.stringify(list))
  } catch {
    /* storage full/blocked — watchlist just won't persist */
  }
}

export function loadAlerts(owner: string | null = null): AlertEvent[] {
  try {
    const raw = localStorage.getItem(alertsKey(owner))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as AlertEvent[]) : []
  } catch {
    return []
  }
}

export function saveAlerts(list: AlertEvent[], owner: string | null = null): void {
  try {
    localStorage.setItem(alertsKey(owner), JSON.stringify(list.slice(0, 50)))
  } catch {
    /* ignore */
  }
}

/** Wallet address remembered for silent reconnect (onlyIfTrusted). Local only. */
export function loadLastWallet(): string | null {
  try {
    return localStorage.getItem(LAST_WALLET_KEY)
  } catch {
    return null
  }
}

export function saveLastWallet(addr: string | null): void {
  try {
    if (addr) localStorage.setItem(LAST_WALLET_KEY, addr)
    else localStorage.removeItem(LAST_WALLET_KEY)
  } catch {
    /* ignore */
  }
}
