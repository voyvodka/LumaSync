import type { Catalogue } from "@/features/i18n/catalogue";
import type enSettings from "@/locales/en/settings";

const settings: Catalogue<typeof enSettings> = {
  title: "Ayarlar",
  pages: {
    general: "Genel",
    apps: "Uygulamalar",
    appearance: "Görünüm",
    updates: "Güncellemeler",
    help: "Yardım",
    about: "Hakkında",
  },
  help: {
    guide: {
      label: "Kurulum rehberi",
      description: "İlk çalıştırma adımları: bir ışık bağla, LED'leri ayarla, Ambilight'ı aç.",
      action: "Yeniden göster",
      shown: "Rehber pencerenin üstünde yeniden açıldı",
      alreadyDone: "Tüm adımlar zaten tamam — gösterilecek bir şey kalmadı",
    },
    guides: {
      label: "Rehberler",
      description: "LumaSync'i yükleme, her ışık türünü kurma ve sık görülen sorunları çözme; GitHub'da, İngilizce.",
      action: "Oku",
    },
    logs: {
      label: "Kayıt klasörü",
      description: "Hata bildirimi için LumaSync'in kayıt dosyaları. Sen paylaşmadıkça bu bilgisayarda kalırlar.",
      action: "Klasörü aç",
      error: "Kayıt klasörü açılamadı",
    },
    diagnostics: {
      label: "Tanılama bilgisi",
      description:
        "Hata bildirimi için uygulama sürümünü, sistemini ve nelerin bağlı olduğunu kopyalar. Adres, cihaz kimliği ya da anahtar içermez; hiçbir şey gönderilmez.",
      action: "Kopyala",
      copied: "Kopyalandı",
      failed: "Kopyalanamadı",
    },
    issue: {
      label: "Sorun bildir",
      description:
        "Tarayıcında, uygulama sürümü ve sistem bilgisi doldurulmuş yeni bir GitHub kaydı açar. Sen orada gönderene kadar hiçbir şey gönderilmez.",
      action: "Bildir",
    },
    discussions: {
      label: "Sorular ve fikirler",
      description: "GitHub Discussions'ta soru sor, öneride bulun ya da kurulumunu paylaş.",
      action: "Forum",
    },
    shortcuts: {
      show: "Göster",
      label: "Klavye kısayolları",
      zoomIn: "Arayüzü büyüt",
      zoomOut: "Arayüzü küçült",
      zoomReset: "Arayüz normal boyutta",
    },
  },
  language: {
    label: "Arayüz dili",
  },
  about: {
    tagline: "Ekran senkronlu ortam aydınlatması",
    local: "Ekranın bu bilgisayarda işlenir, hiçbir yere yüklenmez. LumaSync internete yalnızca güncellemeler ve Hue Bridge'i bulmak için bağlanır. Philips Hue'nun üreticisi Signify tarafından yapılmadı ve onaylanmadı.",
    copyVersion: "Sürümü kopyala",
    copied: "Kopyalandı",
    copyFailed: "Kopyalanamadı",
    site: "Site",
    source: "Kaynak kod",
    notes: "Sürüm notları",
    license: "GPL-3.0 lisansı",
  },
  nav: {
    switchToCompact: "Kompakt pencere",
    compact: "Kompakt",
    backToCompact: "Kompakt pencereye dön",
    switchToFull: "Tam pencere",
    sections: {
      lights: "Işıklar",
      devices: "Cihazlar",
      system: "Ayarlar",
      "room-map": "Oda",
    },
  },
  startupTray: {
    launchAtLogin: "Bilgisayar açılınca başlat",
    readError: "LumaSync'in bilgisayar açılınca başlayıp başlamadığı okunamadı",
    writeError: "Açılışta başlatma değiştirilemedi — tekrar dene",
  },
  launchLights: {
    label: "LumaSync açılınca",
    hint: "LumaSync başladığında, bilgisayar açılınca başlaması dahil, ışıkların ne yapacağı.",
    resume: "Son mod",
    off: "Işıklar kapalı",
  },
  awayLights: {
    label: "Kilitliyken veya uykudayken kapat",
    hint: "Bilgisayar kilitlenince, uyuyunca ya da ekranı kapanınca ışıklar söner; dönünce çalışan mod geri gelir. macOS ve Windows.",
  },
  closeAction: {
    label: "Kapat düğmesi",
    hint: "Pencereyi kapatınca ne olacağı. Arka planda çalışırken simgesi menü çubuğunda (Windows'ta bildirim alanında) durur; çıkmak ışıkları durdurur.",
    tray: "Arka planda çalış",
    quit: "Çık",
  },
  notifications: {
    label: "Bildirimler",
    hint: "Sistem bildirimleri; örneğin pencere gizliyken simge menüsünden yapılan bir seçim başarısız olduğunda.",
  },
  stripOffNotice: {
    label: "Şerit kapalıysa haber ver",
    hint: "Şerit ya da WLED cihazı, çıkışı kapalıyken bağlanınca kısa bir uyarı.",
  },
  apps: {
    hint: "Uygulama öne gelince seçtiğin ışık başlar. Uygulama kapanınca önceki ışık, kendi parlaklığı ve görünümüyle geri gelir. Yalnızca bu listedeki uygulamalar saklanır, bu bilgisayarda; hiçbir yere bir şey gönderilmez.",
    empty: "Oyunu ya da oynatıcıyı aç, sonra buradan ekle.",
    add: "Uygulama ekle",
    open: "Açık uygulamalar",
    noneToAdd: "Başka açık uygulama yok",
    readFailed: "Açık uygulamalar listelenemedi. Tekrar dene.",
    light: "{{name}} için ışık",
    lightIs: "{{name}} için ışık: {{light}}",
    off: "Işıklar kapalı",
    pick: "Işık seç",
    on: "Şu an etkin",
    sceneGone: "Sahnesi silinmiş",
    remove: "Çıkar: {{name}}",
    removed: "Çıkarıldı: {{name}}",
    undo: "Geri al",
    saveFailed: "Değişiklik kaydedilemedi. Liste olduğu gibi duruyor",
    notStarted: "Işık başlatılamadı. Işıklar olduğu gibi kaldı",
    noOutputOn: "Aydınlatma başlamadı — Çıkışlar'daki bütün ışıklar kapalı",
    others: "Diğer tam ekran uygulamalar",
    othersHint: "Listede olmayıp ekranı kaplayan her uygulama: tarayıcıda bir film, ama bir sunum da. Işığı, pencere kapanınca ya da tam ekrandan çıkınca biter.",
    othersNone: "Işık değişmesin",
    unsupported: "Bu masaüstü (Wayland) önde hangi uygulamanın olduğunu söylemiyor, bu yüzden ışık kendiliğinden başlayamaz.",
  },
  uiZoom: {
    label: "Arayüz boyutu",
    hint: "Ana pencereyi ve test resimleri çubuğunu ölçekler. Kompakt pencere onunla büyür; tam pencere yalnızca fazla küçük kalırsa. ⌘/Ctrl ile + − 0 da değiştirir.",
    p90: "%90",
    p100: "%100",
    p110: "%110",
    p125: "%125",
  },
  motion: {
    label: "Hareketi azalt",
    hint: "Tüm LumaSync pencerelerinde animasyonları azaltır. Kapalıyken sisteminin ayarı geçerli olur.",
  },
  nerdStats: {
    label: "Canlı istatistikler",
    description: "Kare hızını ışıklarının yanında, canlı çıkış değerlerini burada gösterir. Kapalıyken uygulama biraz daha az iş yapar.",
  },
};

export default settings;
