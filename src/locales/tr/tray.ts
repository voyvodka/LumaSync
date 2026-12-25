import type { Catalogue } from "@/features/i18n/catalogue";
import type enTray from "@/locales/en/tray";

const tray: Catalogue<typeof enTray> = {
  openSettings: "LumaSync'i Aç",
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
  tooltipOff: "LumaSync · Işıklar kapalı",
  tooltipPicture: "LumaSync · Test resmi",
  outcome: {
    notStarted: "{{mode}} başlamadı",
    partial: "{{mode}} bir ışık eksik başladı",
    notOff: "Işıkların hepsi kapanmadı",
  },
  status: {
    off: "○ Işıklar kapalı",
    picture: "● Test resmi",
    running: "● {{mode}} · {{outputs}}",
    runningNoOutputs: "● {{mode}}",
    runningLights: "● {{mode}} · {{lit}}/{{total}} ışık",
    forApp: "● {{mode}} · {{outputs}} · açık uygulama için",
    forAppNoOutputs: "● {{mode}} · açık uygulama için",
  },
  hint: {
    title: "LumaSync çalışmaya devam ediyor",
    body: {
      taskbar: "Simgesi görev çubuğunun ucunda, ^ okunun arkasında olabilir. Pencereyi geri getirmek için simgeye tıkla.",
      menuBar: "Simgesi menü çubuğunda. Pencereyi geri getirmek için tıkla ve LumaSync'i Aç satırını seç.",
      panel: "Simgesi panelde. Pencereyi geri getirmek için menüsünden LumaSync'i Aç satırını seç.",
      minimized: "Bu masaüstünde tepsi yok, bu yüzden pencere küçültüldü. LumaSync'i yeniden başlatmak da pencereyi geri getirir.",
    },
  },
};

export default tray;
