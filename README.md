# BlockWebAI

Blockbench, referansların ve yapay zekâ oturumların aynı sayfada. Tek küçük bir Rust programı bilgisayarında çalışır, arayüz tarayıcıda açılır. Electron yok, Node yok.

![İki yapay zekânın sonuçları yan yana](docs/karsilastir.png)

## Ne yapıyor

- **Referans masası:** resim, sprite ya da 3D dosya bırak, önemli yeri kutuyla işaretle, yanına not yaz. Yapay zekâ işaretleri ve notları görür.
- **Paralel oturumlar:** en fazla üç yapay zekâ, her biri kendi Blockbench'inde. Birbirinin modeline dokunamazlar.
- **Onay ve geçmiş:** şekil, doku ve animasyonu sırayla onaylarsın. Her sürüm saklanır, geri dönebilirsin.
- **Karşılaştırma:** sonuçlar yan yana ve birlikte döner, birini seçersin.
- **Telefon ve tablet:** aynı Wi-Fi'da kodla eşleşir. Modeli çevirir, onay verir, yapay zekâya yazar, istersen Blockbench'i orada açarsın.

## Başlatma

Programı aç. Edge ya da Chrome varsa uygulama penceresinde, yoksa tarayıcında açılır. Masaların `Belgeler/BlockWebAI` klasöründe durur.

Yapay zekâ olarak bilgisayarında kurulu Claude Code ya da Codex kullanılır. Kendi hesabınla, kendi penceresindeki gibi açılır. Bu program giriş bilgilerini görmez ve saklamaz.

Pencere kapandıktan iki dakika sonra program da kapanır. Yapay zekâ çalışıyorsa ya da ev ağı açıksa açık kalır.

| Seçenek | Ne yapar |
|---|---|
| `--tab` | Uygulama penceresi yerine tarayıcı sekmesi açar |
| `--silent` | Pencere açmaz, adresi yazar |
| `--port 48620` | Başka kapı numarası |
| `BLOCKWEBAI_HOME` | Dosyalar için başka klasör |

## Telefon bağlama

![Telefonda eşleştirme, masa, oturum ve karşılaştırma](docs/telefon.png)

Sağ üstte **Telefon bağla**, sonra ağ iznini aç ve kare kodu okut. İzin kapalıyken program yalnızca bu bilgisayara cevap verir. Açıkken de yalnızca ev ağından, kodla eşleşen cihazlar girer. Windows ilk seferde güvenlik duvarı izni sorabilir, yalnızca özel ağlara izin ver.

Ev ağındaki bağlantı şifreli değildir (http). Güvenmediğin ortak bir ağda açma.

Eşleşen cihaz terminale yazamaz. Bu izni cihaz listesinden ayrıca verirsin, çünkü terminal bilgisayarda komut çalıştırabilir.

## Geliştirme

Rust ve Node 22 gerekir. Node yalnızca derlerken kullanılır.

```sh
npm ci
npm run build            # dist/: Blockbench, motor ve arayüz
cargo build --release    # target/release/blockwebai, tek dosya
cargo test && npm test
```

`npm run build -- --ui` yalnızca arayüzü, `-- --frame` Blockbench'in kendisi dışındaki her şeyi yeniler. Hangi Blockbench ve hangi Blockbench-MCP sürümünün kullanıldığı `sources.json` içinde yazar, yenilemek için oradaki commit değiştirilir.

Nasıl kurulduğu ve neden böyle olduğu: [docs/YAPI.md](docs/YAPI.md)
