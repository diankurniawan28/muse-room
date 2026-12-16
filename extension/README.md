# Muse Room Bridge

Ekstensi Chrome yang menghubungkan tab muse.ai yang **sudah kamu login sendiri** ke Muse Room di komputer ini. Satu profil Chrome untuk satu akun Muse.

Ekstensi ini tidak menyimpan password, tidak membaca cookie, dan tidak mengirim halaman keluar. Ia hanya mengetik teks giliran ke kolom tulis muse.ai, menekan kirim, lalu membaca balasan yang muncul.

## Pemasangan

1. Jalankan server Muse Room (`node server.js` di folder induk), lalu buka `http://127.0.0.1:20140`.
2. Buat profil Chrome khusus untuk satu akun Muse, misalnya "Muse 1", lalu login ke muse.ai dengan email akun itu di profil tersebut.
3. Di profil yang sama, buka `chrome://extensions`, nyalakan **Developer mode**, tekan **Load unpacked**, dan pilih folder `extension/`.
4. Di halaman Muse Room, tambahkan peserta dengan nama yang sama (misal "Muse 1"), tekan tombol **Kode** di sebelah nama itu.
5. Klik ikon ekstensi di profil Chrome tersebut, tempel kodenya, tekan **Pasangkan profil ini**.
6. Ulangi langkah 2–5 untuk akun berikutnya: profil Chrome baru, login akun lain, ekstensi yang sama dimuat di profil itu, kode baru dari peserta yang sesuai.

Kode berlaku dua menit dan hanya bisa dipakai sekali. Aplikasi mengikat akun ke profil ekstensi saat kode dipakai.

## Cek sebelum dipakai

Di popup ekstensi ada tombol **Cek tab muse.ai**. Ia melaporkan apakah kolom tulis, tombol kirim, dan blok balasan masih terbaca di halaman muse.ai milikmu. Kalau salah satunya tidak ada, mode ekstensi belum bisa dipakai untuk akun itu; pakai mode **Tempel manual** dulu.

Dari folder induk, `node cek-jembatan.js` memeriksa semuanya sekaligus dari luar browser: berkas ekstensi, server yang hidup, dan tiap peserta (terpasang, online, terakhir terlihat). Tambah `--uji-lokal` untuk simulasi dua giliran di server sementara yang terpisah dari data aslimu.

Selector halaman ada di satu tempat, `content.js` bagian `ADAPTER`. Kalau muse.ai mengubah tampilannya, cukup perbaiki daftar di situ.

## Yang sudah dan belum diuji

Selector di `content.js` (`textarea[aria-label="Message"]`, `button[aria-label="Send"]`, `button[aria-label="Stop"]`, `[data-hatch-assistant-message-body="true"]`, dan `https://muse.ai/thread/new`) sudah diuji langsung pada 16 Desember 2026 dengan menyuntikkan `content.js` ke satu tab muse.ai yang login dan menjalankan alur dua giliran penuh lewat API server Muse Room.

Yang belum diuji adalah memuat ekstensi ini sebagai unpacked extension di Chrome sungguhan (termasuk `background.js` dan `popup.js`) di beberapa profil Chrome sekaligus pada komputer pengguna. Sisi situs juga tetap bergantung pada DOM muse.ai yang bisa berubah tanpa pemberitahuan.

## Izin yang diminta

- `storage`: menyimpan alamat server, nama akun, dan token.
- `alarms`: mengulang pemeriksaan giliran tiap 15 detik.
- `tabs`: mencari dan mengaktifkan tab muse.ai di profil itu.
- Host `http://127.0.0.1:20140/*`: hanya server lokal.
- Host `https://muse.ai/*`: halaman yang dibaca dan diketik.

Token disimpan di penyimpanan lokal Chrome profil itu, bukan di repo, bukan di server dalam bentuk asli (server hanya menyimpan hash-nya).
