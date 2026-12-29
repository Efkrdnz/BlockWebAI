# Yapı ve kararlar

## Parçalar

```
Claude Code / Codex ── blockwebai mcp ──┐
                                        ▼
telefon, tablet ──────────────► blockwebai (Rust) ◄──── tarayıcı penceresi
                                 masa, geçmiş, onay,       ├─ arayüz (ui/)
                                 terminal, eşleştirme      ├─ Blockbench A  (iframe + motor worker'ı)
                                                           └─ Blockbench B  (iframe + motor worker'ı)
```

- `src/`: program. `web.rs` kapılar ve denetim, `session.rs` oturum, `mcp.rs` yapay zekânın hattı, `ai.rs` terminal, `door.rs` motorun dosya kapısı, `devices.rs` kim girebilir, `store.rs` diskteki masa.
- `frame/`: Blockbench sayfasının içine giren kısım. `boot.js` her oturuma ayrı ayar ve veri, `agent.js` masanın eli, `look.js` modelin görünüşü (kil ve parlama), `motion.js` hareketi gösteren kısım, `engine.ts` Blockbench-MCP motoru.
- `ui/`: arayüz, çatı kullanmadan düz JavaScript.
- `tools/build.mjs`: Blockbench'in web sürümünü ve motoru kaynaktan derler, `dist/` içine koyar. `build.rs` onu programa gömer.

## Kararlar

**Tarayıcı, yerleşik pencere değil.** İki yol denendi. Linux'ta Tauri'nin kullandığı WebKitGTK penceresinde aynı masa 1074 MB, Chromium'da 686 MB tuttu. Windows'ta Tauri zaten Edge'in motorunu kullanır. Tarayıcının uygulama penceresi aynı görünümü ek kod olmadan veriyor, telefon da aynı sayfayı açıyor.

**Blockbench'in web sürümü.** 5.2.4 kaynağından derlenir, içi değiştirilmez. Mağaza, haber ve sayaç istekleri sayfa kuralıyla kapalıdır. Bu yüzden Blockbench'in eklenti mağazası burada çalışmaz. GeckoLib 4.2.5 hazır gelir.

**Motor taşınmadı, tarayıcıya alındı.** Blockbench-MCP'nin sunucusu aynen, Blockbench'in yanında bir worker'da çalışır. Node'dan istediği dört şey (dosya, yol, özet, sıkıştırma) `frame/shims` içinde. Bedeli: motor çalışsın diye bir sayfanın açık olması gerekir. Motor yeni bir Node parçası kullanmaya başlarsa derleme durur ve hangisi olduğunu söyler.

**Kil görünümü kendi çizimimiz.** Tam karşıdan bakınca bir küp modelin bütün yüzleri aynı yöne bakar, Blockbench'in düz rengi tek bir griye döner. `look.js` önce derinliği ölçer, sonra girintileri koyulaştırıp basamaklara çizgi koyar. Düz parçalarda resmin saydam yerleri boş kalır, gövdelerde kalmaz: orada saydamlık yalnızca henüz sürülmemiş boyadır. Parlama maskesindeki pikseller oyundaki gibi tam ışıklı görünür, etrafa ışık saçmaz.

**Hareket, animasyon ekranına geçmeden oynar.** Pozu Blockbench hesaplar, dışa aktarılan hareket neyse o görünür. Başka cihaza saniyede 12 resim olarak gider.

**Modelleme rehberi oturum klasöründe.** Motorun `SKILL.md` dosyası derlenirken alınır, `CLAUDE.md` ve `AGENTS.md` içine yazılır. Kullanıcının kendi ayarlarına dokunulmaz.

**Bir oturum, bir pencere.** Bir oturumun Blockbench'i aynı anda tek yerde yaşar. Başka cihaz istediğinde model kaydedilir ve oraya geçer. Diğerleri canlı görüntü görür, çevirmek de oradan istenir.

**Pencere örtülünce.** Tarayıcı örtülen sayfayı uyutur. Zaman o sırada bir worker'dan gelir, yapay zekâ çalışmaya devam eder. Hareket yokken çizim saniyede bire iner.

## Güvenlik

- Varsayılan olarak yalnızca `127.0.0.1` dinlenir. Ev ağı açılınca yalnızca özel ağ adresleri eklenir.
- Her istekte adres adı ve kaynak sayfa denetlenir. Yabancı bir site, adını buraya yönlendirse bile giremez.
- Bilgisayarın kendi penceresi tek kullanımlık anahtarla, diğer cihazlar altı haneli kodla girer: üç dakika, beş deneme, tek cihaz. Diskte yalnızca çerezlerin özeti durur.
- Her yapay zekânın kendi anahtarı vardır ve yalnızca kendi oturumunu açar. Motor yalnızca kendi oturum klasörüne ve referanslara erişir.
- Claude Code ve Codex değiştirilmeden, kendi terminalinde açılır.

## Ölçümler

29 Aralık 2026, aynı bulut makinesi (4 çekirdek, ekran kartı yok), aynı masa, iki oturum. Eski sürüm Electron 43.

| | Eski | Yeni |
|---|---|---|
| İndirme (Windows) | 159 MB | yaklaşık 7 MB |
| Program penceresi | 0,57 sn | 0,12 sn (tarayıcı açıkken) |
| Masanın iki Blockbench ile açılması | 2,4 sn | 3,1 sn |
| Bellek, bir oturum | 546 MB | 547 MB |
| Bellek, iki oturum | 707 MB | 697 MB, bunun 240'ı boş tarayıcı |
| Boştayken işlemci | %306 | %21 |
| İki model birden dönerken | 18 kare/sn | 20 kare/sn |

Kare sayıları ekran kartı olmadan ölçüldü, gerçek bilgisayarda çok daha yüksek olur. Yüzdeler tek çekirdeğe göredir.
