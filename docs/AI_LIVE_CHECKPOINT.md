# AI Economic Engine — bukti runtime 25 Desember 2026

## Hasil nyata

- Operator menjalankan satu pengajuan baru melalui `retry_public_engine_ai --request-id 2 --confirm` setelah preflight: enabled true, key terpasang (nilainya tidak ditampilkan), RAW tersedia, daily limit 1, used_today 0.
- Pengajuan baru: request **3**, attempt **2**, UUID `4a6401c5-5c02-4668-bb02-0c42145dd1d9`. Request 1 dan 2 tidak direset atau ditimpa.
- Pembacaan GET publik sesudah pemrosesan mengembalikan **ready**, narasi non-null, periode Q3 2026, factRefs hanya `metrics.pmtb_share`, serta **expertReview null**. Ini bukti generasi tersimpan dan akses publik tanpa approval Admin, bukan bukti review ekonom.
- Error provider 503 sebelumnya tetap merupakan kejadian historis. Tidak ada perubahan model/key, prompt, validator, data sumber, batas kuota, atau billing untuk memperoleh hasil ini. Penyebab internal 503 lama tidak ditetapkan dari satu keberhasilan baru.

## Pemulihan tampilan

Dashboard dikembalikan dari teks manual ke komponen `PublicEngineAIRequest` existing. Tidak ada UUID produksi atau narasi hasil model yang di-hardcode ke frontend. Tombol **Lihat penjelasan AI** mengambil percobaan terbaru untuk konteks yang sama; request ready tersimpan dipakai ulang, bukan mengulang inferensi. Hasil yang tidak cocok dengan data terkini disembunyikan. Mount tidak melakukan generasi otomatis.

Narasi yang belum ditinjau ahli langsung dapat dibaca dengan disclaimer. Admin hanya menambahkan metadata tinjauan ahli yang terikat versi; penarikan dan audit lama tetap ada. Konsumsi yang belum memenuhi syarat tidak diisi nol atau narasi buatan.

## Bukti dan batas

- Regresi dashboard awal: tiga kasus gagal saat teks manual masih terpasang. Sesudah pemulihan: 22 tes Economic Engine, 21 client/recovery, TypeScript/build, dan lima kelompok integrasi dashboard React → Django/SQLite disposable lulus. Provider integrasi adalah sintetis; pisahkan dari bukti request 3 nyata di atas.
- Prompt tidak diubah agar identitas input request 3 yang berhasil tetap berlaku. Teks model masih perlu penilaian bahasa/ekonomi manusia; terdapat salah tulis singkatan pada respons. Jangan menyunting record diam-diam atau memberi label ahli untuk memperbaiki kesan kualitas.
- Pemulihan source tidak dengan sendirinya membuktikan frontend terbaru sudah ter-deploy. Pemeriksaan tampilan produksi setelah deployment merupakan gate terpisah. Tidak melakukan deploy manual atau inferensi tambahan.
