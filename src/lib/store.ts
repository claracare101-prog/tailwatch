// Watchlist + in-tab alerts — localStorage only, no account, no backend.
//
// Honest scope: alerts fire only while this tab is open (polling the
// keyless multi-token endpoint every 30s). There is no push, no server, and
// the UI says so. Notification permission is requested only when the user
// enables alerts, and the in-tab banner works regardless.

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

export function loadWatchlist(): WatchedToken[] {
  try {
    const raw = localStorage.getItem(WATCH_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as WatchedToken[]) : []
  } catch {
    return []
  }
}

export function saveWatchlist(list: WatchedToken[]): void {
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify(list))
  } catch {
    /* storage full/blocked — watchlist just won't persist */
  }
}

export function loadAlerts(): AlertEvent[] {
  try {
    const raw = localStorage.getItem(ALERTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as AlertEvent[]) : []
  } catch {
    return []
  }
}

export function saveAlerts(list: AlertEvent[]): void {
  try {
    localStorage.setItem(ALERTS_KEY, JSON.stringify(list.slice(0, 50)))
  } catch {
    /* ignore */
  }
}
