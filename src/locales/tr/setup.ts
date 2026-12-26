import type { Catalogue } from "@/features/i18n/catalogue";
import type enSetup from "@/locales/en/setup";

const setup: Catalogue<typeof enSetup> = {
  title: "Işıkların",
  light: "Yak",
  lightNamed: "Yak: {{name}}",
  connect: "Bağla",
  connectNamed: "Bağla: {{name}}",
  againNamed: "Tekrar dene: {{name}}",
  opening: "Açılıyor…",
  notAdded: "Eklenemedi",
  searching: "Aranıyor…",
  back: "Geri",
  noLights: "Işığım yok, odaya bak",
  row: {
    usb: "USB aygıtı",
    justPlugged: "Şimdi takıldı",
    onNetwork: "Evdeki ağda",
  },
  missing: {
    usb: {
      title: "USB kablosunu tak",
      text: "Yalnız şarj eden kablo olmasın",
    },
    hue: "Hue Bridge'in fişi takılı olsun",
    wled: "WLED açık olsun",
    sameNetwork: "Bu bilgisayarla aynı ağda",
  },
  askNetwork: {
    title: "Ağda ara",
    what: "Philips Hue ve WLED. macOS izin sorabilir.",
  },
  search: {
    failed: "Arama yapılamadı",
    unsupported: "Bu bilgisayar ağda arayamıyor",
    again: "Tekrar ara",
  },
  notInList: {
    open: "Listede yok mu?",
    title: "Listede yok",
  },
  address: {
    label: "Adres",
    placeholder: "Adres, örn. 192.168.1.50",
    ask: "Ara",
    hint: "WLED adresini Info sayfasında gösterir, Hue uygulaması Hue Bridge'in ayarlarında.",
    nobody: "Bu adreste yanıt veren ışık yok. Açık ve bu ağda mı?",
  },
  unknown: {
    title: "Tanınmayan USB",
    try: "Dene",
    tryNamed: "Dene: {{name}}",
    question: "Bu senin şeridin mi?",
    why: "Başka bir cihazsa, örneğin yazıcıysa, yaptığı iş durabilir. LumaSync bundan sonra her açılışta ona bağlanır.",
    yes: "Şeridim",
  },
  same: {
    question: "“{{name}}” bu mu?",
    usb: "O şimdi takılı değil.",
    wled: "O şimdi yanıt vermiyor.",
    noController: "Onun denetleyicisi yok.",
    yes: "Evet",
    no: "Hayır, yeni",
  },
  goesOff: {
    one: "“{{name}}” sönsün mü?",
    several: "Şeritlerin sönsün mü?",
    usbOrWled: "WLED ile USB şerit şimdilik birlikte yanamıyor.",
    oneWled: "Şimdilik tek WLED cihazı yanabiliyor.",
    yes: "Sönsün",
  },
  replaceBridge: {
    question: "Hue Bridge'inin yerine geçsin mi?",
    why: "LumaSync aynı anda birini kullanır.",
    yes: "Geçsin",
    running: "Önce Hue'yu kapat",
  },
  bridge: {
    title: "Philips Hue",
    press: "Hue Bridge'in düğmesine bas",
  },
  rooms: {
    which: "Hangi oda?",
    whichOne: "Hangisi yansın?",
    ready: "Hue Bridge'de hazır",
    room: "Oda",
    some: "{{count}} / {{all}} ışık",
    none: "Uygun ışık yok",
    current: "Şimdiki",
    noRoom: "Odasız ışıklar",
  },
  lit: {
    screen: "Hue ekranı izliyor",
    on: "Hue yanıyor",
    change: "Değiştir",
    done: "Tamam",
    sides: {
      front: "Önde",
      left: "Solda",
      right: "Sağda",
      behind: "Arkada",
    },
  },
};

export default setup;
