//! What a brand writes: short scripts that talk to the light, and one pure function from colours to
//! bytes. It holds no socket, thread, clock, address or saved secret.
use serde_json::Value;

pub use std::time::Duration;

use crate::light::{Light, Profile};
use crate::shape::{CountFrom, Shape};

pub const fn ms(milliseconds: u64) -> Duration {
    Duration::from_millis(milliseconds)
}

pub const fn secs(seconds: u64) -> Duration {
    Duration::from_secs(seconds)
}

/// What one script may take.
pub const SCRIPT: Duration = secs(8);
/// When a [`Request`] beside the stream is given up.
pub const REPLY: Duration = secs(8);

/// Bytes of an answer. Beside the stream the body of a longer one is left out.
pub const LONGEST_ANSWER: usize = 64 * 1024;

pub type Outcome<T> = Result<T, Trouble>;

/// Everything that can go wrong, as the app and the user need to tell it apart. Closed: a brand adds
/// a sentence, never a code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    Silent,
    /// A search still finds it, and none of its answers to questions arrive: a firewall on this computer,
    /// or another program that has it. Tried again like a silent one.
    Unheard,
    /// It answered, and said no. The number is the device's own, for the log.
    Refused(i64),
    NeedsPairing,
    NeedsUser(UserStep),
    Unsupported,
    /// An answer this build cannot read.
    Garbled(&'static str),
    /// The cable is out, or the other end closed the connection.
    Gone,
    /// The script's time is over. Tried again like a silent light, never at once.
    TimedOut,
    /// The light is wanted differently now, and this script was stopped for it.
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UserStep {
    PressButton,
    AllowLocalControl,
    UpdateFirmware,
    PowerCycle,
    /// It is listed and takes no more data: only the plug helps.
    Replug,
    SetZoneCount,
    /// The first universe is not one the light listens to, or the last one is past the protocol's end.
    SetUniverse,
    /// Its wireless mesh carries no stream.
    MoveToWifi,
    SwitchOffDynamicLighting,
    /// Said by the host in place of [`Trouble::Unheard`] where it knows, and never by a driver.
    AllowInFirewall,
}

/// Who a light is.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Met {
    /// Outlives an address: a MAC, a serial number, in lower case. `None` where the device has none,
    /// or not here: on a cable the app falls back to the USB serial number or the port.
    pub identity: Option<String>,
    pub model: Option<String>,
    pub name: Option<String>,
}

/// One thing the user can place and switch behind one connection: a header, a controller.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Part {
    pub part: u16,
    /// Where the parts are devices of their own and their numbers move. It comes back in
    /// [`Setup::identity`] and decides, not the number.
    pub identity: Option<String>,
    /// As the device says it. `None`: the app counts them.
    pub name: Option<String>,
    /// Only where the device says that too.
    pub kind: Option<PartKind>,
}

/// What a device or a part of one is, of those that are told apart at a glance.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartKind {
    Keyboard,
    Mouse,
    GraphicsCard,
    Memory,
    Motherboard,
    MousePad,
    Headset,
    HeadsetStand,
    Gamepad,
    Speakers,
    Microphone,
    /// Something in the computer, the device does not say what.
    Case,
}

/// A part of a connection that the app has taken and not put back: it is lit, or dark after an Off.
#[derive(Clone, Debug, PartialEq)]
pub struct Held {
    pub part: u16,
    /// Pictures are sent to it now.
    pub lit: bool,
    /// What was saved of it, also after an Off.
    pub before: Option<Before>,
}

impl Held {
    /// A field of that; null where there is none.
    pub fn saved(&self, field: &str) -> &Value {
        let before = self.before.as_ref();
        before.map_or(&Value::Null, |before| &before.0[field])
    }
}

/// How to find the brand.
#[derive(Clone, Copy, Debug)]
pub enum Seek {
    /// Sent to all; every answer goes to [`Driver::met`].
    Ask {
        to: &'static [To],
        port: u16,
        bytes: &'static [u8],
    },
    /// [`Driver::met`] gets `name=<instance>` and the TXT record, one `key=value` a line: see [`txt`].
    Mdns(&'static str),
    Serial(&'static [Usb]),
    Hid(&'static [Hid]),
    /// A program on this computer, listening on the port of [`Card::wire`].
    Here,
    /// Cannot be found: the user types where it is.
    ByHand,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum To {
    Broadcast,
    Multicast([u8; 4]),
}

/// A value of an mDNS answer.
pub fn txt<'a>(answer: &'a [u8], key: &str) -> Option<&'a str> {
    std::str::from_utf8(answer)
        .ok()?
        .lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
}

/// One USB id of a serial port. A port is opened for a brand only through that brand's own list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Usb {
    pub vid: u16,
    pub pid: u16,
    /// High for a chip with USB of its own, which reads nothing otherwise; low where it resets the
    /// board.
    pub dtr: bool,
    /// The product name to ask for where other things carry the same id.
    pub product: Option<&'static str>,
}

impl Usb {
    pub const fn id(vid: u16, pid: u16) -> Self {
        Self {
            vid,
            pid,
            dtr: false,
            product: None,
        }
    }

    /// A chip with USB of its own.
    pub const fn native(vid: u16, pid: u16) -> Self {
        Self {
            dtr: true,
            ..Self::id(vid, pid)
        }
    }
}

/// The USB device behind a connection, as the system lists it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UsbDevice {
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
}

/// A HID device. `None` matches any.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hid {
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    /// Usage page and usage: which of a device's collections to open.
    pub usage: Option<(u16, u16)>,
}

impl Hid {
    pub const fn id(vid: u16, pid: u16) -> Self {
        Self {
            vid: Some(vid),
            pid: Some(pid),
            usage: None,
        }
    }

    pub const fn usage(mut self, page: u16, usage: u16) -> Self {
        self.usage = Some((page, usage));
        self
    }
}

/// How bytes reach the light. What [`Link::hear`] hands over depends on it: a datagram, a HID input
/// report, a TCP message, or on a cable everything that came until the line went quiet.
#[derive(Clone, Copy, Debug)]
pub enum Wire {
    Udp {
        port: u16,
        /// The light answers to this port of ours, not to the sender's.
        answers_on: Option<u16>,
    },
    Serial {
        baud: u32,
    },
    /// Reports with their id in front, 0 for a device without ids. `feature`: they go out as feature
    /// reports, not as output reports.
    Hid {
        feature: bool,
    },
    Tcp {
        port: u16,
        framing: Framing,
    },
}

impl Wire {
    pub const fn udp(port: u16) -> Self {
        Self::Udp {
            port,
            answers_on: None,
        }
    }

    /// The one port of ours its answers come to, where it has one.
    pub const fn answers_on(&self) -> Option<u16> {
        match self {
            Self::Udp { answers_on, .. } => *answers_on,
            _ => None,
        }
    }

    pub const fn is_cable(&self) -> bool {
        matches!(self, Self::Serial { .. } | Self::Hid { .. })
    }
}

/// Where a message ends in a stream of bytes.
#[derive(Clone, Copy, Debug)]
pub struct Framing {
    /// Bytes that have to be there before the length is known.
    pub head: usize,
    /// How many follow the head. `None`: this is not our protocol.
    pub body: fn(&[u8]) -> Option<usize>,
}

/// The fixed facts of a brand.
#[derive(Clone, Copy, Debug)]
pub struct Card {
    /// The name in the saved list, and of the brand's files.
    pub brand: &'static str,
    pub seek: Seek,
    pub wire: Wire,
    /// `false`: it never says anything, so a dead one cannot be told from a working one.
    pub answers: bool,
    /// The least time between two writes, whoever makes them: over all lights of one cable or TCP
    /// connection, and on UDP over all lights of the brand. The app waits it out, also inside a frame.
    pub apart: Duration,
}

/// When to send.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pace {
    /// Between two frames.
    pub gap: Duration,
    /// The gap is a floor (a cable, a protocol's limit). Else it is a rate: a late wake does not push
    /// every later slot.
    pub hard: bool,
    /// How soon after the last frame a new picture may go that comes ahead of the beat
    /// ([`Picture::ahead`](crate::lane::Picture::ahead)). `None`: a gap, as any other. With it the light
    /// follows the beat of whoever posts, also when that is late.
    pub closest: Option<Duration>,
    /// A still picture goes out again this often.
    pub refresh: Duration,
    /// How often [`Driver::check`] is called.
    pub check: Option<Duration>,
    /// How many frames may wait for their answer, and when one stops counting. With one, a question is a
    /// message under way too: it waits for the answer to a frame, and the next frame for the answer to it.
    pub in_flight: Option<(u8, Duration)>,
}

impl Pace {
    /// The start for a light nobody has measured.
    pub const CAREFUL: Self = Self {
        gap: ms(100),
        hard: false,
        closest: None,
        refresh: secs(1),
        check: None,
        in_flight: None,
    };
}

/// What a light looked like, as its own driver writes it. It goes to disk, so it survives a crash.
#[derive(Clone, Debug, PartialEq)]
pub struct Before(pub Value);

/// What [`Driver::look`] read.
pub struct Look<S> {
    /// Who answers at this address, where its answers say so. An app that expected somebody else
    /// stops here.
    pub met: Option<Met>,
    /// Only where the device says what it is.
    pub kind: Option<PartKind>,
    pub shape: Shape,
    /// The places are in metres. `false`: the device has them without a measure, so the user may have to
    /// stretch each axis.
    pub to_scale: bool,
    pub count_from: CountFrom,
    /// The counts that look right, for the page to offer. Empty: any.
    pub counts: Vec<u16>,
    /// It may stay dark until the user has done this. That is not sure, so it is lit all the same.
    pub hint: Option<UserStep>,
    pub profile: Profile,
    pub pace: Pace,
    /// Frames go to this port instead of the card's.
    pub port: Option<u16>,
    /// What it shows now. `None`: it has no state of its own to put back.
    pub before: Option<Before>,
    /// It is showing a stream now. `None`: it cannot be told.
    pub streaming: Option<bool>,
    /// It is off, or as dark as [`End::Dark`] leaves it. `None`: it cannot be told.
    pub dark: Option<bool>,
    /// What `frame` will need.
    pub session: S,
}

impl<S> Look<S> {
    /// The careful start; a driver names what differs.
    pub fn new(shape: Shape, count_from: CountFrom, session: S) -> Self {
        Self {
            met: None,
            kind: None,
            shape,
            to_scale: true,
            count_from,
            counts: vec![],
            hint: None,
            profile: Profile::SRGB,
            pace: Pace::CAREFUL,
            port: None,
            before: None,
            streaming: None,
            dark: None,
            session,
        }
    }

    /// The app calls it on whatever `look` returned: a damaged or hostile answer may name any count
    /// and any place, and memory, sampling and drawing are made from them.
    pub fn checked(self) -> Outcome<Self> {
        if self.shape.is_sound() {
            Ok(self)
        } else {
            Err(Trouble::Garbled("shape"))
        }
    }
}

/// What the app knows about this light: set by hand, by its place, or by an earlier session.
#[derive(Clone, Debug, Default)]
pub struct Setup {
    pub part: u16,
    /// The saved identity, see [`Part::identity`].
    pub identity: Option<String>,
    pub model: Option<String>,
    /// For a serial port or a HID device.
    pub usb: Option<UsbDevice>,
    /// Set by hand, or the layout's total for a chain round the screen. It wins over the device: a
    /// frame has this length, and the driver drops what the device does not have.
    pub zones: Option<u16>,
    /// How many zones the light had when it last worked, for one that can misreport them.
    pub known_zones: Option<u16>,
    pub blend: Option<bool>,
    pub variant: Option<Variant>,
    pub universe: Option<u16>,
    pub baud: Option<u32>,
    /// The strip has a white LED per pixel, which makes this light at full:
    /// [`NEUTRAL`](crate::rounding::NEUTRAL) or a tone of its own.
    pub white: Option<[f32; 3]>,
    /// Which channel the strip wants first.
    pub order: Option<[usize; 3]>,
    /// This installation, for protocols that name the sender.
    pub me: [u8; 16],
    /// The system is lighting this device itself: Windows' Dynamic Lighting.
    pub system_lights_it: bool,
    /// What is saved of this light and has not been put back, after a crash too. For one that says
    /// nothing about a stream, the difference to what it shows now can answer [`Look::streaming`].
    pub before: Option<Before>,
}

impl Setup {
    /// The count for a light that cannot say it.
    pub fn zones_by_hand(&self) -> Outcome<u16> {
        self.zones
            .filter(|zones| *zones > 0)
            .ok_or(Trouble::NeedsUser(UserStep::SetZoneCount))
    }

    /// The count for a light that has said it.
    pub fn zones_or(&self, device: u16) -> (u16, CountFrom) {
        self.zones_by_hand()
            .map_or((device, CountFrom::Device), |zones| {
                (zones, CountFrom::User)
            })
    }
}

/// A second wire format of the same device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Variant {
    Drgb,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    PutBack,
    Dark,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Get,
    Put,
    Post,
    /// No HTTP: the body as one line of JSON over a TCP connection of its own, and one line back. The
    /// status is then 200.
    Line,
}

/// A question to another port than the stream's. `{token}` in the path is the saved secret, filled in
/// by the app: no driver and no log line ever holds it. `header` carries what a login of this session
/// gave, and `Debug` leaves its value out.
#[derive(Clone, PartialEq)]
pub struct Request {
    pub method: Method,
    pub port: u16,
    pub path: &'static str,
    pub header: Option<(&'static str, String)>,
    pub body: Option<Value>,
}

impl Request {
    pub fn get(port: u16, path: &'static str) -> Self {
        Self {
            method: Method::Get,
            port,
            path,
            header: None,
            body: None,
        }
    }

    pub fn send(method: Method, port: u16, path: &'static str, body: Value) -> Self {
        Self {
            method,
            body: Some(body),
            ..Self::get(port, path)
        }
    }

    pub fn line(port: u16, body: Value) -> Self {
        Self::send(Method::Line, port, "", body)
    }

    pub fn with(mut self, name: &'static str, value: &str) -> Self {
        self.header = Some((name, value.to_owned()));
        self
    }
}

impl std::fmt::Debug for Request {
    fn fmt(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
        out.debug_struct("Request")
            .field("method", &self.method)
            .field("port", &self.port)
            .field("path", &self.path)
            .field("header", &self.header.as_ref().map(|(name, _)| name))
            .field("body", &self.body)
            .finish()
    }
}

/// Whom one question of [`Link::seek`] goes to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    /// The light's own address.
    Alone,
    /// The groups of [`Seek::Ask`]: every light of the brand, and whoever else listens.
    Everybody,
}

/// The questions of one [`Link::seek`], one after the other, each for [`SIGHT`]. A light that answers is
/// not looked for through everybody.
pub const SEEKS: [Reach; 3] = [Reach::Alone, Reach::Alone, Reach::Everybody];
pub const SIGHT: Duration = ms(400);

/// The only way a script reaches its light. Every call ends: by an answer, its own limit, the end of
/// [`SCRIPT`] ([`Trouble::TimedOut`], and every later call says the same), or
/// [`Trouble::Cancelled`]. What arrived before the script began is gone, a notice nobody asked for
/// too: what may have changed since the last script has to be asked. On a cable it runs whole: no other
/// light of the same cable writes in between.
pub trait Link {
    fn send(&mut self, bytes: &[u8]) -> Outcome<()>;
    /// The next message from this light. [`Trouble::Silent`] after `within`.
    fn hear(&mut self, within: Duration) -> Outcome<Vec<u8>>;
    /// The status, and the body where it is JSON. [`Trouble::Garbled`] for one over [`LONGEST_ANSWER`].
    fn request(&mut self, request: Request) -> Outcome<(u16, Value)>;
    /// Asks [`Card::seek`] again and hands over this light's own answer, as [`Driver::met`] gets it:
    /// for what a light says there and nowhere else. Whom it asks: [`SEEKS`].
    fn seek(&mut self) -> Outcome<Vec<u8>> {
        Err(Trouble::Unsupported)
    }
    fn pause(&mut self, time: Duration) -> Outcome<()>;
    /// A number no question of the last 255 carried.
    fn fresh(&mut self) -> u8;
    /// Reads a HID feature report, its id in front.
    fn feature(&mut self, _id: u8, _len: usize) -> Outcome<Vec<u8>> {
        Err(Trouble::Unsupported)
    }
    /// The HID report descriptor.
    fn descriptor(&mut self) -> Outcome<Vec<u8>> {
        Err(Trouble::Unsupported)
    }
    /// Every held part of this connection, this light's own from `enter` on. For what the parts of a
    /// board share: the last one to leave puts it back.
    fn held(&mut self) -> Vec<Held> {
        vec![]
    }
}

const TRIES: usize = 3;
const ANSWER: Duration = ms(400);

/// Asks up to three times. `question` gets a number of its own, and `read` compares it where the
/// protocol carries one, so an answer to something older is never taken for this one.
pub fn ask_numbered<T>(
    link: &mut dyn Link,
    question: impl FnOnce(u8) -> Vec<u8>,
    read: impl Fn(&[u8], u8) -> Option<T>,
) -> Outcome<T> {
    let number = link.fresh();
    let question = question(number);
    for _ in 0..TRIES {
        link.send(&question)?;
        loop {
            match link.hear(ANSWER) {
                Ok(heard) => {
                    if let Some(answer) = read(&heard, number) {
                        return Ok(answer);
                    }
                }
                Err(Trouble::Silent) => break,
                Err(other) => return Err(other),
            }
        }
    }
    Err(Trouble::Silent)
}

/// [`ask_numbered`] for a protocol without numbers.
pub fn ask<T>(
    link: &mut dyn Link,
    question: &[u8],
    read: impl Fn(&[u8]) -> Option<T>,
) -> Outcome<T> {
    ask_numbered(link, |_| question.to_vec(), |heard, _| read(heard))
}

/// Waits until no answer has come for `gap`: where answers carry no number, a late one to an older order
/// would do for the next. A light that never stops talking is not waited for.
pub fn quiet(link: &mut dyn Link, gap: Duration) -> Outcome<()> {
    for _ in 0..20 {
        match link.hear(gap) {
            Ok(_) => {}
            Err(Trouble::Silent) => break,
            Err(other) => return Err(other),
        }
    }
    Ok(())
}

pub struct Frame<'a, L> {
    /// One per zone, in wire order: as many as [`Look::shape`] has.
    pub light: &'a [L],
    /// Brightness for a light whose profile takes it apart from the colours; else 1.
    pub level: f32,
    /// Goes up by one per frame, and round. It runs on over sessions.
    pub seq: u8,
    /// The picture jumped: no fade.
    pub cut: bool,
}

/// What one step sends, in buffers that are kept between steps.
#[derive(Default)]
pub struct Out {
    packets: Vec<Vec<u8>>,
    used: usize,
    requests: Vec<Request>,
    rest: Duration,
}

impl Out {
    /// An empty buffer for one datagram, report or message.
    pub fn packet(&mut self) -> &mut Vec<u8> {
        if self.used == self.packets.len() {
            self.packets.push(Vec::new());
        }
        let packet = &mut self.packets[self.used];
        self.used += 1;
        packet.clear();
        packet
    }

    pub fn push(&mut self, bytes: impl AsRef<[u8]>) {
        self.packet().extend_from_slice(bytes.as_ref());
    }

    /// Asked beside the stream: a slow answer holds no frame. It arrives in [`Driver::heard`].
    pub fn ask(&mut self, request: Request) {
        self.requests.push(request);
    }

    pub fn packets(&self) -> &[Vec<u8>] {
        &self.packets[..self.used]
    }

    pub fn requests(&self) -> &[Request] {
        &self.requests
    }

    /// The device is busy this long with what was pushed: no light of this connection writes before that
    /// is over.
    pub fn rest(&mut self, time: Duration) {
        self.rest = time;
    }

    pub fn rests(&self) -> Duration {
        self.rest
    }

    pub(crate) fn clear(&mut self) {
        (self.used, self.rest) = (0, Duration::ZERO);
        self.requests.clear();
    }
}

/// What arrives while a light streams. On a shared connection every light of it hears everything.
pub enum Heard<'a> {
    Message(&'a [u8]),
    /// The answer to a [`Request`]: the status, and the body where it is JSON.
    Reply(u16, &'a Value),
}

/// What it means. In doubt [`News::Alive`]: a light wrongly given up stays dark.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum News {
    Alive,
    /// It is there, and that says nothing about whose it is: a doubt stays.
    Present,
    /// It took the frame with this [`Frame::seq`].
    Acked(u8),
    /// The stream ended by itself: open again.
    SessionLost,
    /// A person or another app has the light now: leave it alone.
    TakenOver,
    /// It is there and does not do what it is told.
    Trouble(Trouble),
    /// Not from this light, or nothing it means. No sign of life.
    Noise,
}

pub trait Driver: Send + Sync + 'static {
    const CARD: Card;
    /// It has no [`Before`] and still remembers without power what `enter` sets, so an unplugged one is owed
    /// its end when it comes back.
    const KEEPS_OURS: bool = false;
    /// It shows its last picture for as long as nothing comes, for all that is known, and nothing brings its own back.
    /// Out of the list it is made dark, or it would stay lit with nobody left to switch it off.
    const HOLDS: bool = false;
    /// `look` signs in, and that ends the session of whoever was: the brand's own app, or another program.
    /// Then nobody looks only to see how the light is: [`probe`].
    const SIGNS_IN: bool = false;
    type Light: Light;
    /// What lasts from `look` to `leave`: ids in wire order, a login.
    type Session: Send;

    /// Who sent this answer to [`Card::seek`], if it is one of ours.
    fn met(_answer: &[u8]) -> Option<Met> {
        None
    }

    /// The lights behind this connection, for a device that has several.
    fn parts(_link: &mut dyn Link, _setup: &Setup) -> Outcome<Vec<Part>> {
        Ok(vec![Part::default()])
    }

    /// One try to get a secret from the light. The app keeps it.
    fn pair(_link: &mut dyn Link) -> Outcome<String> {
        Err(Trouble::Unsupported)
    }

    /// Reads the light and changes nothing on it. [`Before`] holds what `leave` puts back and no more.
    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Self::Session>>;

    /// Makes it take a stream. `now` is what `look` read, not what the disk remembers. Until there is a
    /// picture any time may pass between the two: a place in a list that moves is read again here.
    fn enter(
        _link: &mut dyn Link,
        _now: Option<&Before>,
        _session: &mut Self::Session,
    ) -> Outcome<()> {
        Ok(())
    }

    /// Colours to bytes. Pure.
    fn frame(session: &mut Self::Session, frame: &Frame<Self::Light>, out: &mut Out);

    /// The held parts of this connection, before the first picture and whenever one comes or goes.
    fn held(_session: &mut Self::Session, _held: &[Held]) {}

    /// Asks whether the light is still ours. The answer comes to [`Driver::heard`].
    fn check(_session: &mut Self::Session, _out: &mut Out) {}

    fn heard(_session: &mut Self::Session, _heard: &Heard) -> News {
        News::Noise
    }

    /// Somebody else has the light now, and nothing more is sent to it. This gives back what it still
    /// keeps of ours where nobody sees it: the stored colour of a lamp that is off, a brightness. It
    /// never switches the light on and never undoes what was chosen since, so it asks first.
    fn last_word(
        _link: &mut dyn Link,
        _before: Option<&Before>,
        _session: &mut Self::Session,
    ) -> Outcome<()> {
        Ok(())
    }

    /// The end. `before` comes from disk, and after a crash there is no session. For [`End::Dark`] the
    /// light has already been sent a black picture as long as its last one. `Ok` ends the app's debt to
    /// the light, so a light that answers has to have answered here.
    fn leave(
        _link: &mut dyn Link,
        _before: Option<&Before>,
        _session: Option<&mut Self::Session>,
        _end: End,
    ) -> Outcome<()> {
        Ok(())
    }
}

/// What [`probe`] came to.
pub enum Probed<S> {
    /// It is there, and this is who it is. No more can be asked without signing somebody out.
    Seen(Met),
    Looked(Box<Look<S>>),
}

/// How a light is, without a change for anybody who uses it.
pub fn probe<D: Driver>(link: &mut dyn Link, setup: &Setup) -> Outcome<Probed<D::Session>> {
    if D::SIGNS_IN {
        let answer = link.seek()?;
        let met = D::met(&answer).ok_or(Trouble::Garbled("search"))?;
        return Ok(Probed::Seen(met));
    }
    let look = D::look(link, setup)?.checked()?;
    Ok(Probed::Looked(Box::new(look)))
}
