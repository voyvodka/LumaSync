import type { Catalogue } from "@/features/i18n/catalogue";
import type enTray from "@/locales/en/tray";

const tray: Catalogue<typeof enTray> = {
  openSettings: "LumaSync'i Aç",
  openUpdate: "LumaSync'i Aç (Güncelleme Var)",
  turnOff: "Işıkları Kapat",
  turnOn: "Işıkları Aç",
  ambilight: "Ambilight",
  solidColor: "Sabit Renk",
  effect: "Efekt",
  named: "{{mode}} ({{name}})",
  scenes: "Sahneler",
  brightness: "Parlaklık (%{{percent}})",
  percent: "%{{percent}}",
  closeOverlays: "Takılan Pencereleri Kapat",
  quit: "LumaSync'ten Çık",
  tooltip: "LumaSync · {{mode}}, %{{percent}}",
  tooltipForApp: "LumaSync · {{mode}}, %{{percent}} · açık uygulama için",
  tooltipOff: "LumaSync · Işıklar kapalı",
  tooltipPicture: "LumaSync · Ekranda ayarlanıyor",
  tooltipTrouble: "LumaSync · {{what}}",
  dark: {
    title: "Işıklar kendiliğinden söndü",
    body: "{{what}}. Düzeltmek için LumaSync simgesinin menüsünü aç.",
  },
  outcome: {
    notStarted: "{{mode}} başlamadı",
    partial: "{{mode}} bir ışık eksik başladı",
    notOff: "Işıkların hepsi kapanmadı",
  },
  trouble: {
    line: "{{what}} · {{way}}",
    light: "{{name}}: {{word}}",
    leds: "LED kurulumu gerekli",
    capture: "Ekran yakalama durdu",
    several: "{{count}} sorun",
    screen: "Ekran bekleniyor",
    noLight: "Bağlı ışık yok",
    words: {
      notConnected: "bağlı değil",
      openFailed: "açılamadı",
      repair: "yeniden eşleştir",
      noLights: "ışık yok",
      usedElsewhere: "başka uygulamada",
      needsUpdate: "güncelleme gerekir",
      stopped: "durdu",
      streamStopped: "yayın durdu",
    },
    to: {
      device: "Cihaza Git",
      lights: "Işıklara Git",
      setup: "Kuruluma Git",
      screen: "Ekran Seç",
      addLight: "Işık Ekle",
    },
  },
  hint: {
    title: "LumaSync çalışmaya devam ediyor",
    body: {
      taskbar: "Simgesi görev çubuğunun ucunda, ^ okunun arkasında olabilir. LumaSync'i açmak için simgeye tıkla.",
      menuBar: "Simgesi menü çubuğunda. Pencereyi geri getirmek için tıkla ve LumaSync'i Aç satırını seç.",
      panel: "Simgesi panelde. Pencereyi geri getirmek için menüsünden LumaSync'i Aç satırını seç.",
      minimized: "Bu masaüstünde tepsi yok, bu yüzden pencere küçültüldü. LumaSync'i yeniden başlatmak da pencereyi geri getirir.",
    },
  },
};

export default tray;
