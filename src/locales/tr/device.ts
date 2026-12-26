import type { Catalogue } from "@/features/i18n/catalogue";
import type enDevice from "@/locales/en/device";

const device: Catalogue<typeof enDevice> = {
  strip: {
    color: {
      default: "Varsayılan",
      summary: "{{kelvin}} K · γ {{gamma}} · ×{{saturation}}",
      edit: "Ayarla",
      hint: "Beyaz noktası, ton ve doygunluk; ışıklarının rengini birbirine eşitlemek için. Görüntü ne kadar kararınca ışıkların söneceği de burada. Şimdilik tek ayar hepsine uygulanır: şeritlere de Hue'ya da.",
    },
    state: {
      connecting: "Bağlanıyor…",
      connected: "Bağlı",
      unlit: "Yanmıyor",
      reconnecting: "Çıkarıldı",
      replug: "Kabloyu çıkarıp tak",
      firmwareMismatch: "Uyumsuz bellenim",
    },
    name: {
      rename: "{{name}} adını değiştir",
      renameHint: "Bir ad yaz; Enter saklar, Esc geri alır. Boş bırakırsan cihazın adına döner.",
      saveFailed: "Ad kaydedilemedi.",
    },
    row: {
      controller: "Denetleyici",
      layout: "Düzen",
      firmware: "Bellenim",
      speed: "Hız",
      chip: "LED çipi",
      colorOrder: "Renk sırası",
      color: "Renk",
      health: "Sağlık kontrolü",
      device: "Cihaz",
      ledCount: "LED sayısı",
    },
    hint: {
      switch: "Kapalıyken LumaSync onu bırakır; başka bir uygulama kullanabilir.",
      firmware: "Denetleyicinin belleniminin konuştuğu protokol. Hazır denetleyicilerin ve Arduino yazılımlarının çoğu Adalight çalıştırır. LumaSync v1, LumaSync için yazılmış bellenim içindir; bağlanınca kendini tanıtır.",
      chip: "SK6812 RGBW'yi yalnızca ayrı bir beyaz LED'i olan şerit için seç. WS2812B, WS2811 ve diğer üç renkli şeritler WS2812B kullanır.",
      speed: "Adalight yazılımının derlendiği baud hızı; çoğunda {{usual}}. Şerit başka bir hızda karanlık kalır. Yazılım daha hızlısını destekliyorsa gecikme kısalır, en çok da uzun şeritte.",
      colorOrder: "Renkleri yer değiştiren bir şeridi düzeltir; örneğin kırmızı yeşil görünüyorsa. Sırayı bul, doğrusunu senin için bulur.",
      health: "Portun var olduğunu, desteklendiğini ve açıldığını, ardından bellenimin yanıt verdiğini kontrol eder. Adalight hiç yanıt vermez; onunla kontrol portta biter; alışılmıştan farklı bir hızda ise ardından denetleyiciyi dinler.",
    },
    layoutValue: "{{count}} LED · {{edges}} kenar",
    layoutNone: "Kurulmadı",
    action: {
      connect: "Bağlan",
      retry: "Tekrar dene",
      flash: "Yanıp söndür",
      flashing: "Yanıp sönüyor…",
      settings: "Ayarla",
      openInMap: "Oda haritasında aç",
      addToMap: "Oda haritasına ekle",
      edit: "Düzenle",
      setUp: "Kur",
      check: "Kontrol et",
      checkAgain: "Tekrar kontrol et",
      checking: "Kontrol ediliyor…",
      checkSpeed: "Hızı kontrol et",
      identify: "Sırayı bul",
      more: "{{name}} için daha fazla",
      changeController: "Denetleyicisini değiştir",
      forget: "Unut",
    },
    flash: {
      question: "Şerit yanıp söndü mü?",
      yes: "Evet",
      no: "Hayır",
      notSent: "Yanıp söndürme şeride ulaşmadı. Bağlı olduğunu kontrol edip tekrar dene.",
      busy: "Işıkları bir test ya da test resmi kullanıyor. Onu durdurup tekrar dene.",
      failed: "Yanıp söndürme başlayamadı. Hiçbir şey değişmedi.",
      help: {
        title: "Kontrol edilecekler, en olasıdan başlayarak:",
        ground: "Şeridin kendi 5 V güç kaynağı var ve bu kaynağın eksisi denetleyicinin eksisine bağlı.",
        data: "Veri kablosu denetleyicinin veri pininde ve şeride DIN ucundan giriyor (oklar ondan uzağa bakar).",
        firmware: "Aşağıdaki bellenim ayarı denetleyicide çalışanla aynı.",
      },
    },
    firmware: {
      assumed: "Denetleyici ne çalıştırdığını söylemedi; şerit en yaygın olan {{profile}} ile başladı.",
      mismatch: "Denetleyici {{advertised}} çalıştırdığını söylüyor; {{chosen}} ile şerit karanlık kalır.",
      confirm: "Denetleyici {{advertised}} çalıştırdığını söylüyor. Yine de {{chosen}} kullanılsın mı? Bellenimi bunu konuşmuyorsa şerit karanlık kalır.",
      confirmYes: "{{chosen}} kullan",
      cancel: "Vazgeç",
    },
    speed: {
      current: "Hız: {{speed}} baud",
      inUse: "Işıklar bu şeridi kullanıyor. Şerit yanıyorsa hız doğru.",
    },
    chip: {
      ws2812b: "WS2812B",
      sk6812rgbw: "SK6812 RGBW",
    },
    health: {
      passed: "Tüm adımlar geçti · {{time}}",
      portWorks: "Port çalışıyor · {{time}}",
      never: "Henüz çalıştırılmadı",
      inUse: "Işıklar şu an bu şeridi kullanıyor. Işıkları kapat, sonra tekrar kontrol et.",
    },
    add: {
      newAddress: "Yeni adres",
      newAddressHint: "Yönlendirici cihaza başka bir adres verdiyse buraya yaz. Şerit düzenini korur.",
      changing: "Adı, düzeni ve ayarları olduğu gibi kalır.",
      already: "Bu ışık zaten listende.",
      gone: "Artık orada değil. Tak ya da tekrar ara.",
      tooMany: "En fazla 32 ışık olabilir.",
      notSaved: "Değişiklik kaydedilemedi. Hiçbir şey değişmedi.",
      needsSetting: "Önce onunla ilgili bir bilgi daha gerekiyor. Hiçbir şey değişmedi.",
      hasParts: "Birden çok ışığı var. Onları listeden tek tek ekle.",
      keyNotSaved: "Anahtarı anahtarlığa kaydedilemedi. Anahtarlığın kilidini açıp yeniden dene.",
      failed: "Eklenemedi. Hiçbir şey değişmedi.",
    },
    wledProtocol: "{{port}} portuna {{protocol}} gönderir.",
    ledCountValue: "{{count}} · cihazdan",
    roomMapFailed: "Şerit oda haritasına eklenemedi. Menüsündeki “Oda haritasına ekle” yeniden dener.",
    codeTip: "Neden",
    codeLabel: "Kod",
    forgetConfirm: "{{name}} unutulsun mu? Düzeni ve ayarları da gider; LumaSync açılışta ona bir daha bağlanmaz.",
    forgetFailed: "Şerit unutulmadı. Hiçbir şey değişmedi.",
    forgetLightFailed: "Işık unutulmadı. Hiçbir şey değişmedi.",
    hardwareFailed: "Değişiklik kaydedilmedi; şerit önceki ayarında kalıyor.",
  },
  healthCheck: {
    failTitle: "Sağlık kontrolü başarısız",
    failBody: "Kabloyu kontrol et ve kontrolü tekrar çalıştır.",
    serialHealthCodes: {
      SERIAL_HEALTH_OK: {
        label: "El sıkışması başarılı",
        hint: "LumaSync bellenimi yanıt verdi. Gidiş-dönüş gecikmesi ve profil bilgisi alındı.",
      },
      SERIAL_HEALTH_HANDSHAKE_TIMEOUT: {
        label: "El sıkışması yanıtsız",
        hint: "2 s içinde yanıt gelmedi. LumaSync dışı bir bellenim kullanıyorsan Bellenim satırında Adalight'ı seç.",
      },
      SERIAL_HEALTH_IO_ERROR: {
        label: "Bağlantı koptu",
        hint: "Kontrol sırasında şeritle bağlantı koptu. Kabloyu kontrol et ve kontrolü tekrar çalıştır.",
      },
      SERIAL_HEALTH_VERSION_MISMATCH: {
        label: "Protokol sürümü uyumsuz",
        hint: "Bellenim bu uygulamanın tanımadığı bir sürüm bildirdi. LumaSync v1 çerçeveleri göndermeyi sürdürüyor; şerit karanlık kalırsa LumaSync'in yeni bir sürümüne bak.",
      },
      SERIAL_HEALTH_FIRMWARE_MISMATCH: {
        label: "Bellenim profili uyumsuz",
        hint: "Denetleyici seçilenden farklı bir profil bildiriyor. Bellenim satırında onun bildirdiğini seç.",
      },
      SERIAL_HEALTH_PROTOCOL_ERROR: {
        label: "Protokol hatası",
        hint: "Denetleyici beklenmedik bir yanıt verdi: parazitli bir kablo ya da eski veya farklı bir protokol konuşan bir bellenim. Başka bir USB kablosu dene ya da Bellenim satırına bak.",
      },
      SERIAL_HEALTH_WORKER_PANIC: {
        label: "Sağlık kontrolü beklenmedik şekilde durdu",
        hint: "Kontrol tamamlanamadı. Tekrar çalıştır; durmaya devam ederse LumaSync'i yeniden başlat.",
      },
      LIST_PORTS_FAILED: {
        label: "Seri portlar okunamadı",
        hint: "Sistem port listesini döndürmedi. Portları başka bir uygulamanın tutmadığını kontrol edip tekrar dene.",
      },
      PORT_VISIBLE: {
        label: "Port bulundu",
        hint: "Seçili port sistem tarafından listeleniyor.",
      },
      PORT_NOT_FOUND: {
        label: "Port bulunamadı",
        hint: "Seçili port listelenmiyor. Kabloyu kontrol edip yeniden tak.",
      },
      PORT_SUPPORTED: {
        label: "Desteklenen adaptör",
        hint: "USB adaptörü desteklenen denetleyici listesinde.",
      },
      PORT_UNSUPPORTED: {
        label: "Desteklenmeyen adaptör",
        hint: "Bu port desteklenen bir USB denetleyici değil. Başka bir port seç.",
      },
      CONNECT_OK: {
        label: "Port açıldı",
        hint: "Port açıldı.",
      },
      SERIAL_SPEED_CONFIRMED: {
        label: "Hız doğrulandı",
        hint: "Denetleyici bu hızda yanıt verdi.",
      },
      SERIAL_SPEED_UNCONFIRMED: {
        label: "Hız doğrulanamadı",
        hint: "Denetleyiciden bu hızda ses çıkmadı. Birçok Adalight yazılımı sessiz kalır; şerit yanmıyorsa yazılımda ayarlı olan hızı seç.",
      },
      CONNECT_FAILED: {
        label: "Port açılamadı",
        hint: "Kabloyu yeniden tak ve tekrar dene.",
      },
      CONNECT_INVALID_INPUT: {
        label: "Port ayarları reddedildi",
        hint: "Sistem port adını veya ayarlarını reddetti. Portu yeniden seç.",
      },
      CONNECT_PERMISSION_DENIED: {
        label: "Portu açma izni yok",
        hint: "Kullanıcı hesabın bu portu açamıyor. Linux'ta kendini dialout grubuna ekleyip yeniden oturum aç.",
      },
      CONNECT_TIMEOUT: {
        label: "Port açılırken zaman aşımı",
        hint: "Sistem portu zamanında açamadı. Kabloyu yeniden tak ve tekrar dene.",
      },
      CONNECT_IO_ERROR: {
        label: "Port açılamadı",
        hint: "Portu başka bir uygulama kullanıyor olabilir. Onu kapat, kabloyu yeniden tak ve tekrar dene.",
      },
      CONNECT_REPLUG_REQUIRED: {
        label: "Sistem portu açmıyor",
        hint: "USB kablosunu çıkar, birkaç saniye bekle ve yeniden tak.",
      },
    },
  },
  page: {
    rail: {
      plugged_one: "{{count}} takılı",
      plugged_other: "{{count}} takılı",
      label: "Cihazlar",
      usbStrip: "USB şerit",
      wledStrip: "WLED {{ip}}",
      unboundStrip: "Şerit",
    },
    wled: {
      manualIp: "WLED IP",
      manualIpPlaceholder: "örn. 192.168.1.50",
      invalidIp: "192.168.1.42 gibi bir IPv4 adresi gir.",
      ipRequired: "Cihazı bulmak için WLED cihazının IP adresini gir.",
      status: {
        discoveryTimeout: "Bu adreste yanıt veren olmadı. Cihazın açık ve aynı ağda olduğunu kontrol et.",
        discoveryUnreachable: "Bu adrese ulaşılamadı. Cihazın açık ve bu bilgisayarla aynı ağda olduğunu kontrol et.",
        bridgeUnreachable: "WLED cihazına erişilemiyor. Açık ve bu ağda olduğunu kontrol et.",
        protocolMismatch: "Bu adres yanıt verdi ama bir WLED cihazı gibi değil. IP'nin WLED denetleyicine ait olduğunu kontrol et.",
        ledCountMismatch: "Cihaz farklı bir LED sayısı bildiriyor.",
        invalidIp: "Bu adres kullanılamaz: loopback, multicast ya da broadcast değil, cihazın kendi IPv4 adresini gir.",
        invalidLedCount: "WLED cihazı geçersiz LED sayısı bildiriyor (0).",
        clientBuildFailed: "Yerel HTTP istemcisi başlatılamadı.",
        sinkNotStarted: "Test etmeden önce cihaza bağlan.",
        workerFailed: "LumaSync isteği tamamlayamadı. Tekrar dene.",
      },
    },
  },
};

export default device;
