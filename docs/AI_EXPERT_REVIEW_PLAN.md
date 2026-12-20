# Implementasi AI publik dan tinjauan ahli — 2026-12-20

## Tujuan dan keputusan pengguna

Pengguna menyetujui perubahan kebijakan: penjelasan Economic Engine boleh tampil setelah lolos validasi sistem, tanpa menunggu approval Admin. Status awal adalah **Belum ditinjau ahli** dengan disclaimer yang jelas. Admin mencatat tinjauan ekonom yang benar-benar telah dilakukan, bukan menyetujui publikasi awal. Tinjauan hanya berlaku untuk teks dan data persis yang ditinjau. Data angka tetap memakai review sumber dan perhitungan backend deterministik.

Ini menggantikan aturan lama review narasi Economic Engine sebelum publikasi; tidak mengubah lifecycle narasi PDB legacy atau publikasi angka.

## Baseline dan izin

- Base: `efe58a4351b0eadbf217128dcdc2210cf0594c5b` di repository AgilePemdigi-2026/Deksi.
- Worktree terpisah: `E:/DEKSI/Deksi-ai-expert-review`, branch `feat/ai-expert-review`.
- Scope: backend kontrak/migrasi sumber, frontend publik/Admin, tes offline dan integrasi disposable, dokumentasi.
- Tidak ada install dependency, panggilan Gemini nyata, perubahan model/kuota, reset riwayat, migrasi database pengguna, deploy, commit/push tanpa izin publikasi baru.
- Bukti produksi historis: RAW worker sudah terlihat dan PMTB lolos; satu uji generasi mendapat 503 UNAVAILABLE; GET metadata model 200. Bukan bukti generasi sudah pulih.

## Batch 1 — dua item

### 1. Kontrak backend dan riwayat tinjauan

- `ready` yang cocok snapshot boleh mengembalikan narasi dan bindings. Tidak ada perubahan nama status antrean existing. `failed`, `unknown`, `rejected`, dan data usang tidak mengekspos narasi.
- Pembacaan hasil menambahkan `contentDigest` dan `expertReview` (null atau metadata terikat versi). Metadata non-null: `expertName`, `reviewedOn` tanggal ISO, `recordedAt`, `contentDigest`, `resultDigest`.
- Status approval lama tanpa metadata ahli tidak boleh menjadi klaim tinjauan ekonom.
- POST review mempertahankan contentDigest/decision/notes dan menambah `expertReview`. Approval baru wajib `{expertName, reviewedOn, confirmed: true}`. Penarikan narasi menggunakan decision rejected, expertReview null. Nama diberitahu tampil publik; tanggal tidak boleh di masa depan.
- Simpan identitas Admin pencatat terpisah dari nama ekonom. Ubah audit one-to-one menjadi riwayat append-only agar penarikan sesudah tinjauan tidak menghapus keputusan lama.
- Antrean Admin menampilkan ready dan approved current, dengan status serta expertReview; approved dapat ditarik, bukan ditinjau ulang secara diam-diam.
- Izin staff aktif, capability, CSRF, binding digest, lock dan readback keputusan tetap berlaku.
- Migrasi hanya ditulis dan diuji pada database disposable. Observasi, RAW, konfigurasi limit kuota, model/provider dan workflow PDB legacy tidak diubah.

### 2. Frontend publik/Admin dan integrasi

- Pulihkan komponen permintaan AI pada dashboard, tetapi teks statis sementara tidak dipromosikan menjadi hasil Gemini atau hasil tinjauan ahli.
- Hanya klik eksplisit yang membuat pengajuan. Mount/reload dan pemeriksaan status tidak membuat inferensi; failed/unknown tidak diulang otomatis.
- Narasi ready/current langsung tampil dengan disclaimer bahasa sederhana; status ahli hanya berdasarkan metadata yang terikat content/result digest dan bindings metrik.
- Catatan status queued/running/failed/unknown/stale tetap jujur. Bedakan isi tak tersedia dari nol, serta gangguan provider dari data kosong.
- Admin menampilkan form nama ekonom, tanggal tinjauan, pengakuan bahwa review benar-benar telah diterima, dan catatan; tindakan bernama **Catat tinjauan ahli**, bukan Setujui publikasi. Penarikan harus eksplisit.
- Penanda operasi dan GET readback harus mencocokkan identitas ahli yang dikirim, bukan hanya decision/digest. Marker tidak menyimpan narasi/secret; jangan mengklaim lock lintas tab/perangkat.

## Bukti selesai teknis

- RED sebelum perubahan perilaku utama; GREEN dengan runner SQLite hermetik existing dan provider sintetis.
- Kasus publik sebelum review, badge setelah review, versi berubah, metadata ahli palsu/kosong/tanggal salah, approval historis, penarikan dan audit tetap ada.
- Upgrade migrasi dengan data sintetis lama dan schema drift diperiksa; tidak disebut PostgreSQL concurrency acceptance.
- Tes client/state/publik/Admin, build/lint, browser sintetis dan minimal satu jalur HTTP/backend disposable sesuai izin. Tidak ada provider jaringan atau database produksi.
- Pisahkan hasil lokal dari deploy, respons Gemini nyata, persetujuan manusia, dan kemudahan bahasa yang dinilai pengguna.

## Gate tersisa

Pengiriman ke GitHub dan deploy baru memerlukan izin terpisah. Uji Gemini baru memerlukan batas percobaan dan identitas baru yang jelas; izin percobaan lama sudah terpakai. Tidak menghapus penanda atau record gagal untuk memaksa inference. Gangguan 503 tidak dapat dinyatakan pulih hanya berdasarkan tes offline.

## Penyelesaian lokal — 20 Desember 2026

Kedua item Batch 1 telah diimplementasikan dan diuji lokal. Backend awal didelegasikan, kemudian parent memeriksa kode, menambah pengujian dan menjalankan integrasi sebenarnya. Laporan worker 195 tes adalah checkpoint sebelumnya; hasil parent setelah penambahan berikut adalah 199 tes, bukan dua suite yang dijumlahkan.

- Backend: **199/199** tes hermetik lulus, termasuk validasi metadata ahli, izin/CSRF, upgrade 0027 → 0028 dengan audit lama, dan kesesuaian model dengan graph migrasi.
- Frontend: **21/21** client/recovery, **21/21** Economic Engine, dan **7/7** client narasi PDB legacy lulus. Run awal suite legacy berhenti karena `HERMES_TEST_SCRATCH` belum diteruskan; setelah environment diperbaiki suite lulus, tanpa perubahan assertion atau kode produk.
- Browser API sintetis: **7** kelompok publik dan **11** kelompok halaman Admin gabungan lulus. Mencakup dua route/satu menu, panel legacy, input pointer, recovery keputusan tanpa POST ulang, izin terpisah, dan pemeriksaan overflow 390/720/1280.
- Integrasi browser React → HTTP Django → SQLite/RAW disposable: **5** kelompok lulus; mount tanpa generasi, satu pengajuan, worker dengan transport model palsu, hasil publik sebelum review, metadata ahli setelah review, serta penarikan. Satu pengajuan dan satu reservasi, dua audit tetap tersimpan, angka tidak berubah; nol panggilan provider nyata. Cleanup DB/RAW terkonfirmasi.
- TypeScript dan production build lulus. Bundle masih memberi warning >500 kB; lint terarah lulus dengan satu warning `react(set-state-in-effect)` existing pada panel Admin.
- `git diff --check` bersih. Remote main saat pemeriksaan masih sama dengan base; tidak ada commit, push, deploy, migrasi produksi, atau inferensi nyata pada penyelesaian lokal ini.

### Perbaikan pengajuan gagal yang tetap tersimpan

Inspeksi parent menemukan bahwa unique context lama juga menghalangi percobaan baru yang diizinkan setelah request gagal. Tambahan minimum adalah `attempt` dalam migrasi 0028 dan command operator `retry_public_engine_ai`; default hanya preview. Hanya `--confirm` persis yang membuat pengajuan baru dengan reservasi kuota existing. Record dan UUID lama tidak ditulis ulang. Klik publik biasa mengambil percobaan terbaru; pembacaan UUID lama tetap historis. Request `unknown`, aktif, konteks berubah, kuota habis, atau percobaan lama yang sudah digantikan ditolak. Pengujian mencakup preview, konfirmasi, larangan flag singkat, kuota, stale input dan nol provider call dari command. Fitur ini belum dijalankan di produksi dan bukan izin inferensi tambahan.

Detail operasional dan risiko downgrade ada di `backend/docs/PUBLIC_ENGINE_AI.md`.
Evaluasi akhir juga menemukan bahwa recovery marker approval Admin dari versi lama dapat menampilkan pesan seolah tinjauan ahli telah dicatat. Regresi browser mereproduksi pesan yang salah; UI kini menamai keputusan historis secara eksplisit sebagai bukan bukti tinjauan ahli. Sebuah kegagalan driver lebih awal diperbaiki dengan menunggu tombol benar-benar enabled sebelum klik, tanpa melemahkan assertion atau memperbolehkan POST ulang. Browser 11 kelompok, integrasi 5 kelompok dan build/lint dijalankan lagi sesudah perbaikan UI tersebut; backend tidak berubah sehingga run 199 tes tetap dipakai. Setelah terdapat beberapa percobaan atau audit untuk satu konteks, constraint schema 0027 tidak dapat mewakili riwayat baru; jangan rollback otomatis atau menghapus sejarah agar migrasi mundur lulus. Backup/rollback serta upgrade/konkurensi PostgreSQL produksi masih gate operator, bukan dibuktikan oleh SQLite.

Receipt sumber dan hasil: `docs/AI_EXPERT_REVIEW_VERIFICATION.json`. Pemeriksaan di atas tidak membuktikan Gemini sudah pulih dari 503, deployment terbaru, review ekonom nyata, atau pemahaman bahasa oleh pengguna. Verifier kanonis tidak dijalankan karena recipe yang terdeteksi memasang dependency dan membuka listener di semua antarmuka, di luar izin.
