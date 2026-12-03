// Tailwatch on-chain cross-check — Solana RPC, read-only.
//
// The risk panel's mint/freeze authority comes from CoinGecko's indexer.
// This module checks the SAME two fields straight from the chain
// (getAccountInfo on the mint account) so the UI can show a "verified
// on-chain" badge that does not depend on any indexer.
//
// SPL mint layout (82 bytes; Token-2022 mints are 420 bytes but share the
// same first 82 bytes), verified live against BONK on 3 Dec 2026:
//   offset 0  — mint_authority: COption, u32 tag (0 = None/revoked,
//               1 = Some, followed by the 32-byte authority pubkey)
//   offset 36 — supply: u64
//   offset 44 — decimals: u8
//   offset 45 — is_initialized: u8
//   offset 46 — freeze_authority: COption, u32 tag (same encoding)
// Owner is TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA (SPL Token) or
// TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb (Token-2022).
//
// No wallet, no signing, no funds: one read-only JSON-RPC call, straight
// from the user's browser. If every RPC is unreachable the caller gets
// { status: 'unavailable' } and the UI says so honestly — it never shows
// a badge it could not verify.

export type MintAuthorities =
  | {
      status: 'ok'
      mintRevoked: boolean
      freezeRevoked: boolean
      owner: string
      rpc: string
    }
  | { status: 'unavailable'; error: string }

const RPCS = ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com']

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

async function fetchOnce(rpc: string, mint: string, timeoutMs: number): Promise<MintAuthorities> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(rpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [mint, { encoding: 'base64', commitment: 'confirmed' }],
      }),
      signal: ctrl.signal,
    })
    if (!res.ok) return { status: 'unavailable', error: `RPC ${res.status}` }
    const json = (await res.json()) as {
      result?: { value: { data: [string, string]; owner: string } | null }
      error?: { message: string }
    }
    if (json.error) return { status: 'unavailable', error: json.error.message }
    const value = json.result?.value
    if (!value) return { status: 'unavailable', error: 'Mint account not found on-chain.' }
    if (value.owner !== TOKEN_PROGRAM && value.owner !== TOKEN_2022_PROGRAM) {
      return { status: 'unavailable', error: `Owner is not a token program (${value.owner}).` }
    }
    const bytes = Uint8Array.from(atob(value.data[0]), (c) => c.charCodeAt(0))
    if (bytes.length < 82) return { status: 'unavailable', error: 'Mint account too short.' }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // COption tag: 0 = None (authority revoked), 1 = Some (still active).
    const mintRevoked = view.getUint32(0, true) === 0
    const freezeRevoked = view.getUint32(46, true) === 0
    return { status: 'ok', mintRevoked, freezeRevoked, owner: value.owner, rpc }
  } catch (e) {
    return {
      status: 'unavailable',
      error:
        e instanceof Error && e.name === 'AbortError'
          ? 'RPC request timed out.'
          : e instanceof Error
            ? e.message
            : 'RPC request failed.',
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchMintAuthorities(mint: string): Promise<MintAuthorities> {
  let lastError = 'No Solana RPC reachable.'
  for (const rpc of RPCS) {
    const r = await fetchOnce(rpc, mint, 8000)
    if (r.status === 'ok') return r
    lastError = r.error
  }
  return { status: 'unavailable', error: lastError }
}
