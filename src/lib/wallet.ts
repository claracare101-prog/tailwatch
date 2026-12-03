// Read-only wallet connect — Phantom (or any wallet injecting window.solana).
//
// Scope, stated plainly: this ONLY reads the wallet's public address so the
// watchlist and alerts can be scoped per-wallet. It never asks for a
// signature, never sends a transaction, never moves funds, and never sends
// the address anywhere — the app is client-side only and the address lives
// in this browser's localStorage as a storage key. No seed phrase or
// private key is ever requested (any prompt asking for one is not from us).
//
// The full address is kept in memory + localStorage ONLY as the key for
// the per-wallet watchlist/alerts. It is never logged, never printed in
// full, and never leaves the browser; the UI shows only the truncated form
// (first 4 … last 4 characters).

export interface SolanaPublicKey {
  toString(): string
}

export interface InjectedSolanaProvider {
  isPhantom?: boolean
  isSolflare?: boolean
  publicKey?: SolanaPublicKey | null
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: SolanaPublicKey }>
  disconnect(): Promise<void>
  on(event: 'accountChanged', cb: (pk: SolanaPublicKey | null) => void): void
  off?(event: 'accountChanged', cb: (pk: SolanaPublicKey | null) => void): void
}

declare global {
  interface Window {
    solana?: InjectedSolanaProvider
  }
}

/** The injected provider, if any wallet is installed. Null = no wallet. */
export function getProvider(): InjectedSolanaProvider | null {
  if (typeof window === 'undefined') return null
  const p = window.solana
  if (!p || typeof p.connect !== 'function' || typeof p.disconnect !== 'function') return null
  return p
}

export function detectWallet(): boolean {
  return getProvider() !== null
}

/**
 * Connect handshake only — no signature is requested. Returns the public
 * address. With `onlyIfTrusted: true` the wallet reconnects silently only
 * if the user has already approved this site before; it never pops a
 * prompt for a first-time user.
 */
export async function connectWallet(opts?: { onlyIfTrusted?: boolean }): Promise<string> {
  const p = getProvider()
  if (!p) throw new Error('No wallet detected — install Phantom to connect.')
  const res = await p.connect(opts)
  const pk = res?.publicKey
  if (!pk) throw new Error('Wallet connected but returned no address.')
  const addr = pk.toString()
  if (!addr) throw new Error('Wallet connected but returned no address.')
  return addr
}

export async function disconnectWallet(): Promise<void> {
  const p = getProvider()
  if (!p) return
  try {
    await p.disconnect()
  } catch {
    /* already disconnected — treat as disconnected */
  }
}

/** Currently connected address, if the provider reports one. */
export function currentAddress(): string | null {
  const p = getProvider()
  return p?.publicKey ? p.publicKey.toString() : null
}
