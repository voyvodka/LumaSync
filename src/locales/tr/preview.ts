import type { Catalogue } from "@/features/i18n/catalogue";
import type enPreview from "@/locales/en/preview";

const preview: Catalogue<typeof enPreview> = {
  tray: {
    show: "LED'leri Ekranda Göster",
  },
  switch: {
    label: "Ekranda göster",
    hint: "LED'lerini ekranda gör, test resimlerini aç",
    held: "LED Kurulumu kendi LED'lerini gösteriyor. Kapatınca bunlar geri gelir.",
  },
  bar: {
    label: "Ekrandaki LED'ler",
    pictures: "Resimler",
    drag: "Taşımak için sürükle",
    close: "Kapat",
    ledsHeld: "LED'ler Ambilight açıkken ekranda gösterilemiyor.",
  },
  lights: {
    off: "Işıklar kapalı",
    strip: {
      notConnected: "Şerit bağlı değil",
      noLeds: "Şeridin LED'leri kurulmamış",
      leftOut: "Şerit yanmıyor",
      lit: "Şerit yanıyor",
    },
    hue: {
      notConnected: "Hue bağlı değil",
      leftOut: "Hue yanmıyor",
      lit: "Hue yanıyor",
    },
  },
  twin: {
    ariaLabel: "LED şerit dijital ikiz kaplaması",
  },
  pictures: {
    label: "Test resimleri",
    own: "Kendi ekranın",
    names: {
      edgeTour: "Kenar turu",
      spiral: "Spiral",
      sunset: "Gün batımı",
      colorFields: "Renk alanları",
      letterbox: "Sinema bantları",
      latency: "Gecikme",
    },
    stop: "{{name}} resmini durdur",
    playing: "Işıklar bunu gösteriyor",
    stopPlaying: "Durdur",
  },
  latency: {
    label: "İşlem gecikmesi",
    about: "İşlem gecikmesi hakkında",
    info: "Bir karenin yakalandığı andan renklerinin ışıklara gönderilmesi bitene kadar geçen süre; son geçişlerin ortancası. USB şeritte kablodaki süre de buna dahil. Ekranın ve ışıkların kendi gecikmeleri ile 50 ms'de bir gönderen Hue akışı dahil değil.",
    measuring: "Ölçülüyor…",
    unseen: "Henüz hiçbir geçiş ışıklara ulaşmadı",
    value: "{{ms}} ms",
  },
  status: {
    PREVIEW_CLOSE_FAILED: "Bir önizleme penceresi kapatılamadı.",
    PREVIEW_SCENE_NO_OUTPUT: "Resmi gösterecek ışık yok. Şeridin ya da Hue köprüsünün bağlantısına bak.",
    PREVIEW_SCENE_CAPTURE_DENIED: "Ekran kaydı kapalı, bu yüzden Ambilight resmi göremiyor.",
    PREVIEW_SCENE_START_FAILED: "Resim başlatılamadı. Işıkların olduğu gibi.",
    PREVIEW_DISPLAY_NOT_FOUND: "Resmin açılacağı ekran artık yok.",
    PREVIEW_RESTORE_FAILED: "Işıkların önceki moduna dönemedi.",
  },
};

export default preview;
