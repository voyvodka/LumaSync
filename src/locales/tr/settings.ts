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
    guides: {
      label: "Rehberler",
      description: "Kurulum ve sık görülen sorunlar; GitHub'da, İngilizce.",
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
    readError: "Bu ayar okunamadı",
    writeError: "Değiştirilemedi, tekrar dene",
  },
  launchLights: {
    label: "LumaSync açılınca",
    resume: "Son mod",
    off: "Işıklar kapalı",
  },
  awayLights: {
    label: "Kilitliyken veya uykudayken kapat",
    hint: "Ekran kapanınca da söner. Döndüğünde önceki mod geri gelir.",
  },
  closeAction: {
    label: "Kapat düğmesi",
    hint: "Arka planda çalışırken simgesi menü çubuğunda, Windows'ta bildirim alanında durur.",
    tray: "Arka planda çalış",
    quit: "Çık",
  },
  notifications: {
    label: "Bildirimler",
    hint: "Pencere gizliyken bir şey ters giderse sistem bildirimi gösterir.",
  },
  stripOffNotice: {
    label: "Şerit kapalıysa haber ver",
    hint: "Kapalı bir şerit bağlanınca kısa bir uyarı gösterir.",
  },
  apps: {
    hint: "Uygulama öne gelince seçtiğin ışık başlar, kapanınca önceki ışık geri gelir. Yalnızca bu listedeki uygulamalar saklanır, bu bilgisayarda; hiçbir yere bir şey gönderilmez.",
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
    notStarted: "Işık başlatılamadı",
    others: "Diğer tam ekran uygulamalar",
    othersHint: "Listede olmayan her tam ekran uygulama; tarayıcıdaki film de, sunum da.",
    othersNone: "Işık değişmesin",
    unsupported: "Bu masaüstünde (Wayland) uygulamaya göre ışık çalışmaz.",
  },
  uiZoom: {
    label: "Arayüz boyutu",
    p90: "%90",
    p100: "%100",
    p110: "%110",
    p125: "%125",
  },
  motion: {
    label: "Hareketi azalt",
    hint: "Kapalıyken sisteminin ayarı geçerli olur.",
  },
  nerdStats: {
    label: "Canlı istatistikler",
    description: "Kare hızını ışıklarının yanında, ayrıntıları burada gösterir.",
  },
};

export default settings;
