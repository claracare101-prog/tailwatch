# Tailwatch — Progress (deploy 4 Des 2026, ~01:40 WIB)

Perintah Japrax 4 Des 01:09 WIB: "CEPETAN KERJAIN Tailwatch" — deploy malam ini.
Eksekutor deploy: subagent (koordinator = parent).

## DEPLOY — SELESAI + TERVERIFIKASI LIVE ✅

- **Source commit:** `50f75f5` ("Jury fix round 6: Analyst-plan aged backtest"), tree clean.
- **Build:** `npm run build` bersih (tsc + vite, 46 modules). Bundle
  `dist/assets/index-Blhn8xFk.js` (372.43 kB) + `index-BDmeb0Sj.css` —
  hash SAMA dengan build 3 Des (deterministik, dist == HEAD).
- **Deploy:** `deploy.sh` → push `gh-pages` `6a34185..384023a`
  ("Deploy Tailwatch to GitHub Pages"). Bundle lama `index-CHip3lse.js`
  terhapus, bundle baru `index-Blhn8xFk.js` terbit.
- **Live:** https://claracare101-prog.github.io/tailwatch/ — HTTP 200,
  Pages status `built`, source branch `gh-pages`.
- **Verifikasi live** (`verify-deploy.py` → `verify-deploy.json`, PASS):
  bundle live = `index-Blhn8xFk.js` (baru, bukan CHip3lse); feed 40 baris
  live; tombol "Connect wallet" ada; halaman How (aged n=150, Spearman
  −0.28, "not a safety verdict", keyless) lengkap; klik Connect tanpa
  wallet → banner jujur "No wallet detected"; **0 console error,
  0 failed request**.
- **Catatan deploy.sh:** skrip gagal di baris `cd ./tailwatch` SETELAH
  push berhasil (path relatif tidak resolve dari worktree) — langkah
  `gh api .../pages` + polling live di dalam skrip TIDAK jalan.
  Pages sudah aktif sebelumnya jadi tidak masalah; verifikasi live
  dilakukan manual (poll curl + `verify-deploy.py`). Push-nya sendiri
  sukses; bug ini tidak menghalangi deploy tapi perlu diperbaiki kalau
  skrip dipakai lagi.
- **Reversible:** rollback = push ulang commit gh-pages sebelumnya
  (lihat "REVERT" di bawah). Tidak ada perubahan data/saldo/apa pun.

## WIRING KUNCI ANALYST — TERVERIFIKASI ULANG ✅

- `.env` di `~/workspace/solana-longtail/.env`, mode 600, DI LUAR repo.
- Ping Pro API `https://pro-api.coingecko.com/api/v3/ping` → 200
  "(V3) To the Moon!"; `simple/price` → 200.
- Grep repo (`src`, `*.md`, `*.json`, `*.html`, `*.ts`): **0 kemunculan
  nilai key**. Nilai key TIDAK PERNAH ditulis di chat/log/laporan/repo.
- Key dipakai server-side/backtest saja; app tetap keyless di browser.

## UJI PHANTOM ASLI — GAGAL DI VM (bukan kode app) ❌

Ronde 2 (4 Des ~01:15–01:30 WIB, skrip `phantom-probe-r2.py`,
`phantom-probe-r2c.py`, `phantom-probe-r2d.py` di `~/workspace/solana-longtail/`):

- **Rute A (BARU): Chromium non-persistent launch + ekstensi uji trivial**
  (content script MAIN-world, `window.__test_injection__`): marker
  `false` di dist lokal — injeksi tetap mati di mode launch kedua.
- **Rute B (BARU): Chromium non-persistent + Phantom v26.44.0 asli:**
  `window.solana`/`window.phantom` `false` di dist lokal; DAN
  `service_workers` KOSONG — background service worker Phantom sendiri
  tidak start di mode ini (di persistent mode sebelumnya SW Solflare
  sempat jalan, tapi content script tetap tidak pernah jalan).
- **Cek C: chrome://extensions (persistent)** — innerText kosong
  (shadow DOM, quirk yang sudah dikenal); tidak membatalkan bukti A/B.
- **Ronde 1 (3 Des, agen a03b07b9 — diringkas):** Phantom v26.44.0 +
  Solflare v2.44.2 asli, wallet throwaway dibuat 2x, onboarding jalan,
  `window.solana` tidak pernah muncul di halaman mana pun; ekstensi uji
  trivial juga tidak jalan; policy file tidak berisi pemblokir ekstensi.
- **Kesimpulan:** pipeline content-script Chromium VM ini mati —
  ekstensi ter-load, service worker bisa jalan, tapi content script
  TIDAK PERNAH dieksekusi (2 mode launch, 2 wallet asli, 1 ekstensi
  uji). Bukan cacat app: bundle Phantom sendiri mendefinisikan
  `window.solana` (isPhantom) dan kode app cocok dengan API itu; mock
  test R5b tetap 20/21 PASS.
- **Rute Firefox + Phantom XPI TIDAK dicoba** — file XPI gagal
  execution-risk check sistem; DILARANG ekstrak/instal/muat tanpa
  persetujuan eksplisit user. Menunggu keputusan parent/user.
- **Satu-satunya verifikasi Phantom yang tersisa: cek HP sekali ketuk
  di bawah.** Deploy tetap jalan atas perintah Japrax (reversible).

## CEK PHANTOM SEKALI KETUK — BUAT JAPRAX / PARENT (HP) 📱

Butuh: HP dengan Phantom terinstal (aplikasi Phantom atau ekstensi
Phantom di browser HP/desktop — BUKAN wallet payout, wallet apa pun
boleh karena connect read-only, tanpa signature, tanpa transaksi).

1. Buka https://claracare101-prog.github.io/tailwatch/ di browser HP.
2. Tunggu feed muncul (baris token menit-lalu, skor Low/Moderate/High).
3. Ketuk **"Connect wallet"** di header → pilih **Phantom** →
   approve connect di Phantom (hanya handshake baca alamat; TIDAK ADA
   permintaan signature — kalau muncul permintaan sign/transaksi,
   TOLAK dan laporkan, itu bukan perilaku app ini).
4. Hasil yang diharapkan: header berubah jadi alamat terpotong
   (mis. `9WzD…e1pk`) + tombol **Disconnect**; watchlist jadi
   per-wallet. Itu = LOLOS.
5. Laporkan ke koordinator salah satu: **"PHANTOM LOLOS — alamat
   terpotong tampil"** atau **"PHANTOM GAGAL — <apa yang terjadi>"**
   (screenshot halaman + pesan error kalau ada).

Kalau HP tidak ada Phantom: ketuk "Connect wallet" saja — hasil yang
benar adalah banner jujur **"No wallet detected — install Phantom to
connect. Your guest watchlist still works without a wallet."** dan feed
tetap jalan. Itu BUKAN gagal; itu fallback jujur yang sudah terverifikasi.

## REVERT — PERINTAH EKSAK (kalau cek HP gagal)

Jalankan dari VM (repo `~/workspace/solana-longtail/tailwatch`):

```bash
cd ~/workspace/solana-longtail/tailwatch
git push origin 6a34185:gh-pages --force
```

Itu mengembalikan live ke bundle lama `index-CHip3lse.js` (commit
gh-pages `6a34185`, sebelum deploy ini). Verifikasi sesudah revert:

```bash
curl -s https://claracare101-prog.github.io/tailwatch/ | grep -o 'index-[A-Za-z0-9_-]*\.js' | head -1
# harus kembali: index-CHip3lse.js (tunggu ~1 menit propagasi Pages)
```

## YANG TIDAK DILAKUKAN MALAM INI

- **TIDAK submit/resubmit Devpost** — gate #40: juri ulang dulu sesudah
  deploy live terverifikasi.
- **TIDAK tulis nilai key Analyst di mana pun.**
- **TIDAK ekstrak/instal XPI Phantom Firefox** (butuh persetujuan user).
