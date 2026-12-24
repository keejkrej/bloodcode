// The app's icons, drawn on a 16 by 16 grid. Each is a list of paths: "s" strokes, "f" fills,
// "c" cuts what was drawn so far. The names are the ones the screens use.
const CIRCLE = "M14.2 8A6.2 6.2 0 1 1 1.8 8A6.2 6.2 0 1 1 14.2 8Z"
const SHIELD = "M8 1.6L13.4 3.6V7.8C13.4 11 11.2 13.4 8 14.5C4.8 13.4 2.6 11 2.6 7.8V3.6Z"
const SQUARE = "M4 2.2H12Q13.8 2.2 13.8 4V12Q13.8 13.8 12 13.8H4Q2.2 13.8 2.2 12V4Q2.2 2.2 4 2.2Z"
const FRAME = "M3.4 3H12.6Q14.4 3 14.4 4.8V11.2Q14.4 13 12.6 13H3.4Q1.6 13 1.6 11.2V4.8Q1.6 3 3.4 3Z"
const FOLDER = "M1.6 12V4.4Q1.6 3 3 3H6L7.6 4.8H13Q14.4 4.8 14.4 6.2V11.6Q14.4 13 13 13H2.8Q1.6 13 1.6 12Z"
const CHAT = "M8 2.2C11.6 2.2 14.4 4.4 14.4 7.4S11.6 12.6 8 12.6Q6.9 12.6 5.9 12.3L3 13.8L3.4 11.2Q1.6 9.6 1.6 7.4C1.6 4.4 4.4 2.2 8 2.2Z"
const PENCIL = "M10.6 2.6L13.4 5.4L5.4 13.4L2.2 13.8L2.6 10.6Z"
const PIN = "M5 2H11L10.4 6.4L12.6 9.2H3.4L5.6 6.4Z"
const DOC = "M4.2 1.8H9.2L12.6 5.2V12.8Q12.6 14.2 11.2 14.2H4.8Q3.4 14.2 3.4 12.8V3.2Q3.4 1.8 4.8 1.8M9 2V5.4H12.4"
const s = (...d) => d.map((p) => ["s", p])
const f = (...d) => d.map((p) => ["f", p])
const SLASH = [["s", "M2.4 2.4L13.6 13.6"]]
const DOT = (x, y, r = 1.1) => `M${x + r} ${y}A${r} ${r} 0 1 1 ${x - r} ${y}A${r} ${r} 0 1 1 ${x + r} ${y}Z`

const ICONS = {
  "1.magnifyingglass": s("M11.4 6.8A4.6 4.6 0 1 1 2.2 6.8A4.6 4.6 0 1 1 11.4 6.8Z", "M10.2 10.2L14 14M6 5.6L7 4.8V8.8"),
  "alarm": s("M13 9A5 5 0 1 1 3 9A5 5 0 1 1 13 9Z", "M8 6.4V9L9.8 10.2", "M1.8 4.4L4.2 2.2M14.2 4.4L11.8 2.2"),
  "archivebox": s("M1.8 3H14.2V6H1.8Z", "M2.8 6V13H13.2V6M6.4 8.8H9.6"),
  "arrow.clockwise": s("M13.2 8.6A5.4 5.4 0 1 1 11.6 4.2L13.4 6", "M13.6 2.6V6.2H10"),
  "arrow.counterclockwise": s("M2.8 8.6A5.4 5.4 0 1 0 4.4 4.2L2.6 6", "M2.4 2.6V6.2H6"),
  "arrow.down": s("M8 2.6V13.2M3.6 8.8L8 13.2L12.4 8.8"),
  "arrow.down.and.line.horizontal.and.arrow.up": s("M2 8H14M8 1V5.4M5.8 3.4L8 5.6L10.2 3.4M8 15V10.6M5.8 12.6L8 10.4L10.2 12.6"),
  "arrow.left": s("M13.4 8H2.8M7.2 3.6L2.8 8L7.2 12.4"),
  "arrow.right": s("M2.6 8H13.2M8.8 3.6L13.2 8L8.8 12.4"),
  "arrow.triangle.branch": s("M4.6 5V11M4.6 8.6Q11.2 9 11.2 6.4", DOT(4.6, 3.4, 1.6), DOT(4.6, 12.6, 1.6), DOT(11.2, 4.8, 1.6)),
  "arrow.triangle.merge": s("M4.6 5V11M4.6 5.4Q5 9 9.6 9", DOT(4.6, 3.4, 1.6), DOT(4.6, 12.6, 1.6), DOT(11.2, 9, 1.6)),
  "arrow.triangle.pull": s("M4 5V11M12 11V6.6Q12 4.4 9.8 4.4H7.8M9.6 2.4L7.6 4.4L9.6 6.4", DOT(4, 3.4, 1.6), DOT(4, 12.6, 1.6), DOT(12, 12.6, 1.6)),
  "arrow.up": s("M8 13.4V2.8M3.6 7.2L8 2.8L12.4 7.2"),
  "arrow.up.and.down": s("M8 1.6V14.4M5 4.4L8 1.4L11 4.4M5 11.6L8 14.6L11 11.6"),
  "arrow.up.left.and.arrow.down.right": s("M2.6 6.4V2.6H6.4M2.8 2.8L6.8 6.8M13.4 9.6V13.4H9.6M13.2 13.2L9.2 9.2"),
  "arrow.up.right.square": s(SQUARE, "M6.2 5.4H10.6V9.8M10.4 5.6L5.6 10.4"),
  "arrow.up.right": s("M4.2 11.8L11.6 4.4M5.6 4.2H11.8V10.4"),
  "arrow.uturn.backward": s("M5.6 3L2.4 6.2L5.6 9.4M2.6 6.2H9.6Q13.4 6.2 13.4 9.6T9.6 13H6.4"),
  "bolt": s("M9 1.6L3.4 9.2H7.6L7 14.4L12.6 6.8H8.4Z"),
  "brain": s("M8 3.2C7 1.4 4.2 1.8 4.2 4.2C2.2 4.6 1.8 7 3 8C1.8 9.4 2.8 11.8 4.6 11.8C5 14 7.4 14.2 8 12.6C8.6 14.2 11 14 11.4 11.8C13.2 11.8 14.2 9.4 13 8C14.2 7 13.8 4.6 11.8 4.2C11.8 1.8 9 1.4 8 3.2ZM8 3.2V12.6M5.4 6.4Q6.8 6.4 6.8 7.8M10.6 6.4Q9.2 6.4 9.2 7.8"),
  "bubble.left": s(CHAT),
  "bubble.left.and.bubble.right": s("M10.4 1.8H3Q1.6 1.8 1.6 3.2V10.6L4 8.6H9Q10.4 8.6 10.4 7.2Z", "M12.4 5.4H13Q14.4 5.4 14.4 6.8V14.2L12 12.2H7.6Q6.2 12.2 6.2 10.8"),
  "calendar.badge.clock": s("M13.6 6V4.2Q13.6 2.8 12.2 2.8H3.4Q2 2.8 2 4.2V12.4Q2 13.8 3.4 13.8H6.4M2 6.4H7M5 1.4V4.2M10.6 1.4V4.2", "M14.4 11A3.4 3.4 0 1 1 7.6 11A3.4 3.4 0 1 1 14.4 11Z", "M11 9.4V11L12 11.8"),
  "camera.viewfinder": s("M1.8 5V3.2Q1.8 1.8 3.2 1.8H5M11 1.8H12.8Q14.2 1.8 14.2 3.2V5M14.2 11V12.8Q14.2 14.2 12.8 14.2H11M5 14.2H3.2Q1.8 14.2 1.8 12.8V11", "M4.6 6H11.4V10.8H4.6Z", DOT(8, 8.4, 1.2)),
  "checkmark": s("M2.8 8.8L6.2 12.2L13.2 3.8"),
  "checkmark.circle": s(CIRCLE, "M5.2 8.4L7.2 10.4L10.9 5.8"),
  "checkmark.shield": s(SHIELD, "M5.6 7.9L7.3 9.6L10.4 5.9"),
  "checkmark.square.fill": [["f", SQUARE], ["c", "M4.8 8.4L7 10.6L11.2 5.4"]],
  "chevron.down": s("M3 5.6L8 10.6L13 5.6"),
  "chevron.left": s("M10.4 3L5.4 8L10.4 13"),
  "chevron.right": s("M5.6 3L10.6 8L5.6 13"),
  "chevron.up": s("M3 10.4L8 5.4L13 10.4"),
  "chevron.up.chevron.down": s("M4.4 6L8 2.4L11.6 6M4.4 10L8 13.6L11.6 10"),
  "circle": s(CIRCLE),
  "circle.inset.filled": [["s", CIRCLE], ["f", DOT(8, 8, 3.6)]],
  "circle.lefthalf.filled": [["s", CIRCLE], ["f", "M8 1.8A6.2 6.2 0 0 0 8 14.2Z"]],
  "clock": s(CIRCLE, "M8 4.4V8.2L10.6 9.8"),
  "cloud": s("M4.6 12.6C2.8 12.6 1.4 11.4 1.4 9.7C1.4 8.1 2.6 7 4 6.9C4.4 4.8 6 3.4 8.1 3.4C10.3 3.4 12 4.9 12.2 7C13.6 7.2 14.6 8.3 14.6 9.8C14.6 11.4 13.4 12.6 11.8 12.6Z"),
  "command": s("M5.6 5.6H10.4V10.4H5.6ZM5.6 5.6H3.9A1.8 1.8 0 1 1 5.6 3.9ZM10.4 5.6V3.9A1.8 1.8 0 1 1 12.1 5.6ZM10.4 10.4H12.1A1.8 1.8 0 1 1 10.4 12.1ZM5.6 10.4V12.1A1.8 1.8 0 1 1 3.9 10.4Z"),
  "cpu": s("M4.4 3.4H11.6Q12.6 3.4 12.6 4.4V11.6Q12.6 12.6 11.6 12.6H4.4Q3.4 12.6 3.4 11.6V4.4Q3.4 3.4 4.4 3.4ZM6.2 6.2H9.8V9.8H6.2ZM6 3.4V1.4M10 3.4V1.4M6 14.6V12.6M10 14.6V12.6M3.4 6H1.4M3.4 10H1.4M14.6 6H12.6M14.6 10H12.6"),
  "desktopcomputer": s("M3 2.6H13Q14.4 2.6 14.4 4V9.4Q14.4 10.8 13 10.8H3Q1.6 10.8 1.6 9.4V4Q1.6 2.6 3 2.6Z", "M6.8 10.8L6.4 13.6H9.6L9.2 10.8M5 13.6H11"),
  "doc": s(DOC),
  "doc.on.doc": s("M7 5.2H12.4Q13.8 5.2 13.8 6.6V12.6Q13.8 14 12.4 14H7Q5.6 14 5.6 12.6V6.6Q5.6 5.2 7 5.2Z", "M10.4 5V3.4Q10.4 2 9 2H3.6Q2.2 2 2.2 3.4V9.4Q2.2 10.8 3.6 10.8H5.4"),
  "ellipsis": f(DOT(3.2, 8, 1.2), DOT(8, 8, 1.2), DOT(12.8, 8, 1.2)),
  "envelope.badge": [["s", "M10 3.6H3Q1.6 3.6 1.6 5V11.4Q1.6 12.8 3 12.8H13Q14.4 12.8 14.4 11.4V7M2 5L8 9.2L10.8 7.2"], ["f", DOT(13, 3.8, 2)]],
  "exclamationmark.circle": [["s", CIRCLE], ["s", "M8 4.4V8.8"], ["f", DOT(8, 11.2, 0.9)]],
  "exclamationmark.triangle": [["s", "M8 2.2L14.6 13.4H1.4Z"], ["s", "M8 6.2V9.6"], ["f", DOT(8, 11.5, 0.8)]],
  "eye": s("M1.2 8Q4 3.4 8 3.4T14.8 8Q12 12.6 8 12.6T1.2 8Z", DOT(8, 8, 2.1)),
  "eye.slash": [["s", "M1.2 8Q4 3.4 8 3.4T14.8 8Q12 12.6 8 12.6T1.2 8Z"], ["s", DOT(8, 8, 2.1)], ...SLASH],
  "flask": s("M9.4 1.6V6L13.4 12.8Q14 14.2 12.6 14.2H3.4Q2 14.2 2.6 12.8L6.6 6V1.6M5.4 1.6H10.6M4.6 10H11.4"),
  "folder": s(FOLDER),
  "folder.badge.plus": s("M14.4 7.4V6.2Q14.4 4.8 13 4.8H7.6L6 3H3Q1.6 3 1.6 4.4V11.8Q1.6 13 2.8 13H8.4", "M12.4 9.4V14.6M9.8 12H15"),
  "gearshape": s("M6.9 1.6H9.1L9.5 3.4L11 4.2L12.8 3.6L13.9 5.5L12.6 6.8V9.2L13.9 10.5L12.8 12.4L11 11.8L9.5 12.6L9.1 14.4H6.9L6.5 12.6L5 11.8L3.2 12.4L2.1 10.5L3.4 9.2V6.8L2.1 5.5L3.2 3.6L5 4.2L6.5 3.4Z", DOT(8, 8, 2)),
  "globe": s(CIRCLE, "M1.8 8H14.2M8 1.8C4.4 5 4.4 11 8 14.2C11.6 11 11.6 5 8 1.8Z"),
  "hammer": s("M3 5.4L6 2.4H9.6L8 4L9.6 5.6L7.2 8L5.6 6.4L4.6 7ZM8.4 6.8L13.6 12L12 13.6L6.8 8.4"),
  "info.circle": [["s", CIRCLE], ["s", "M8 7.4V11.4"], ["f", DOT(8, 4.9, 0.9)]],
  "iphone": s("M4.8 1.6H11.2Q12.4 1.6 12.4 2.8V13.2Q12.4 14.4 11.2 14.4H4.8Q3.6 14.4 3.6 13.2V2.8Q3.6 1.6 4.8 1.6ZM7.2 12.2H8.8"),
  "key": s("M7.6 5.4A3 3 0 1 1 1.6 5.4A3 3 0 1 1 7.6 5.4Z", "M6.8 7.4L13.6 14M11 11.4L12.8 9.6M13 13.4L14.6 11.8"),
  "keyboard": [["s", FRAME], ["s", "M5 10.6H11"], ["f", DOT(4.4, 6, 0.7)], ["f", DOT(6.8, 6, 0.7)], ["f", DOT(9.2, 6, 0.7)], ["f", DOT(11.6, 6, 0.7)], ["f", DOT(5.6, 8.3, 0.7)], ["f", DOT(8, 8.3, 0.7)], ["f", DOT(10.4, 8.3, 0.7)]],
  "laptopcomputer": s("M4 3.4H12Q13.2 3.4 13.2 4.6V10.6H2.8V4.6Q2.8 3.4 4 3.4Z", "M1.2 12.6H14.8"),
  "line.3.horizontal.decrease": s("M2 4.4H14M4.2 8H11.8M6.4 11.6H9.6"),
  "line.3.horizontal.decrease.circle.fill": [["f", CIRCLE], ["c", "M4.4 6H11.6M5.8 8.4H10.2M7.2 10.8H8.8"]],
  "link": s("M6.8 9.2A2.9 2.9 0 0 0 10.9 9.2L13 7.1A2.9 2.9 0 0 0 8.9 3L7.9 4M9.2 6.8A2.9 2.9 0 0 0 5.1 6.8L3 8.9A2.9 2.9 0 0 0 7.1 13L8.1 12"),
  "list.bullet": [["f", DOT(2.8, 4, 1)], ["f", DOT(2.8, 8, 1)], ["f", DOT(2.8, 12, 1)], ["s", "M6 4H14M6 8H14M6 12H14"]],
  "lock": s("M4 7.2H12Q13 7.2 13 8.2V13Q13 14 12 14H4Q3 14 3 13V8.2Q3 7.2 4 7.2ZM5 7V5Q5 2 8 2T11 5V7"),
  "macmini": s("M3.4 5.4H12.6Q14.4 5.4 14.4 7.2V9.8Q14.4 11.2 13 11.2H3Q1.6 11.2 1.6 9.8V7.2Q1.6 5.4 3.4 5.4Z", "M11.4 8.8H11.8"),
  "macstudio": s("M3.6 3.4H12.4Q14 3.4 14 5V11Q14 12.6 12.4 12.6H3.6Q2 12.6 2 11V5Q2 3.4 3.6 3.4Z", "M4.6 9.8H4.9M7 9.8H7.3M10 9.8H11.6"),
  "macwindow": s(FRAME, "M1.6 6H14.4M3.8 4.5H4M5.8 4.5H6"),
  "magnifyingglass": s("M11.6 6.8A4.8 4.8 0 1 1 2 6.8A4.8 4.8 0 1 1 11.6 6.8ZM10.4 10.4L14.2 14.2"),
  "mic": s("M8 1.8Q10.2 1.8 10.2 4V7.4Q10.2 9.6 8 9.6T5.8 7.4V4Q5.8 1.8 8 1.8Z", "M3.4 7.4Q3.4 12 8 12T12.6 7.4M8 12V14.4M5.6 14.4H10.4"),
  "minus": s("M2.6 8H13.4"),
  "minus.magnifyingglass": s("M11.4 6.8A4.6 4.6 0 1 1 2.2 6.8A4.6 4.6 0 1 1 11.4 6.8Z", "M10.2 10.2L14 14M4.8 6.8H8.8"),
  "moon": s("M13.6 9.6A6 6 0 1 1 6.4 2.4A4.8 4.8 0 0 0 13.6 9.6Z"),
  "network": s(DOT(8, 3.2, 1.6), DOT(3.4, 12.6, 1.6), DOT(12.6, 12.6, 1.6), "M8 4.8V8M3.4 11V8H12.6V11"),
  "number": s("M6.4 2.2L5 13.8M11 2.2L9.6 13.8M2.6 5.6H13.8M2.2 10.4H13.4"),
  "paintbrush": s("M13.8 2.2L7.4 8.8L5.8 7.2ZM5.4 7.6L7 9.2Q7 13.4 2.2 13.4Q4 12 3.8 10.4Q3.8 8 5.4 7.6Z"),
  "paintpalette": s("M8 1.8A6.2 6.2 0 1 0 8 14.2C9.3 14.2 9.6 13.2 9.1 12.3C8.5 11.2 9.1 10.1 10.4 10.1H12.2C13.5 10.1 14.2 9.2 14.2 8A6.2 6.2 0 0 0 8 1.8ZM4.6 8.2H4.61M5.9 5.2H5.91M9.3 4.6H9.31M11.6 6.9H11.61"),
  "paperclip": s("M12.8 7.4L7.6 12.6A3.1 3.1 0 0 1 3.2 8.2L8.6 2.8A2.1 2.1 0 0 1 11.6 5.8L6.4 11A1 1 0 0 1 5 9.6L9.8 4.8"),
  "pencil": s(PENCIL, "M9 4.2L11.8 7"),
  "person.2": s(DOT(5.8, 5.2, 2.4), "M1.4 13Q1.4 9.4 5.8 9.4T10.2 13Z", "M10 3A2.4 2.4 0 0 1 10 7.4M12 9.8Q14.6 10.4 14.6 13H12.4"),
  "photo": s(FRAME, "M2 11.4L5.6 7.8L8.6 10.8L10.4 9.2L14 12", DOT(10.8, 6, 1.1)),
  "pin": s(PIN, "M8 9.2V14.4"),
  "pin.fill": [["f", PIN], ["s", "M8 9V14.4"]],
  "pin.slash": [["s", PIN], ["s", "M8 9.2V14.4"], ...SLASH],
  "play": s("M4.8 3.2L12.6 8L4.8 12.8Z"),
  "plus": s("M8 2.6V13.4M2.6 8H13.4"),
  "plus.forwardslash.minus": s("M4.4 2.4V7M2.1 4.7H6.7M9.4 11.6H13.8M12.4 2.6L3.8 13.4"),
  "plus.magnifyingglass": s("M11.4 6.8A4.6 4.6 0 1 1 2.2 6.8A4.6 4.6 0 1 1 11.4 6.8Z", "M10.2 10.2L14 14M4.8 6.8H8.8M6.8 4.8V8.8"),
  "plus.square.on.square": s("M5.6 5.6H12.6Q14.2 5.6 14.2 7.2V12.6Q14.2 14.2 12.6 14.2H7.2Q5.6 14.2 5.6 12.6Z", "M3.4 10.4Q1.8 10.4 1.8 8.8V3.4Q1.8 1.8 3.4 1.8H8.8Q10.4 1.8 10.4 3.4M9.9 7.8V12M7.8 9.9H12"),
  "powerplug": s("M6 1.6V5M10 1.6V5M3.6 5H12.4M4.4 5V7.6Q4.4 11 8 11T11.6 7.6V5M8 11V14.6"),
  "questionmark.circle": [["s", CIRCLE], ["s", "M6 6.4Q6 4.4 8 4.4T10 6.3Q10 7.4 8.8 8Q8 8.4 8 9.4"], ["f", DOT(8, 11.5, 0.9)]],
  "rectangle": s(FRAME),
  "rectangle.split.1x2": s(FRAME, "M1.6 8H14.4"),
  "rectangle.split.2x1": s(FRAME, "M8 3V13"),
  "server.rack": s("M3 2.4H13Q14.2 2.4 14.2 3.6V6.4Q14.2 7.6 13 7.6H3Q1.8 7.6 1.8 6.4V3.6Q1.8 2.4 3 2.4Z", "M3 8.4H13Q14.2 8.4 14.2 9.6V12.4Q14.2 13.6 13 13.6H3Q1.8 13.6 1.8 12.4V9.6Q1.8 8.4 3 8.4Z", "M4.4 5H4.7M4.4 11H4.7M9 5H11.6M9 11H11.6"),
  "shield": s(SHIELD),
  "shield.slash": [["s", SHIELD], ...SLASH],
  "sidebar.left": s(FRAME, "M6 3V13"),
  "sidebar.right": s(FRAME, "M10.2 3V13"),
  "slider.horizontal.3": [["s", "M1.8 4H14.2M1.8 8H14.2M1.8 12H14.2"], ["f", DOT(5, 4, 1.8)], ["f", DOT(10.6, 8, 1.8)], ["f", DOT(6.4, 12, 1.8)]],
  "sparkles": f("M6.4 3L7.8 7L11.8 8.4L7.8 9.8L6.4 13.8L5 9.8L1 8.4L5 7Z", "M12 1L12.8 3.2L15 4L12.8 4.8L12 7L11.2 4.8L9 4L11.2 3.2Z"),
  "speaker.wave.2": s("M2 6V10H4.4L8 13V3L4.4 6Z", "M10.2 6Q11.4 8 10.2 10M12.2 4.2Q14.8 8 12.2 11.8"),
  "square": s(SQUARE),
  "square.and.arrow.down": s("M5.4 5.8H4Q2.8 5.8 2.8 7V12.8Q2.8 14 4 14H12Q13.2 14 13.2 12.8V7Q13.2 5.8 12 5.8H10.6M8 1.6V9.8M5.4 7.4L8 10L10.6 7.4"),
  "square.and.arrow.up": s("M5.4 5.8H4Q2.8 5.8 2.8 7V12.8Q2.8 14 4 14H12Q13.2 14 13.2 12.8V7Q13.2 5.8 12 5.8H10.6M8 10V1.8M5.4 4.2L8 1.6L10.6 4.2"),
  "square.and.pencil": s("M8.4 2.8H4.2Q2.2 2.8 2.2 4.8V11.8Q2.2 13.8 4.2 13.8H11.2Q13.2 13.8 13.2 11.8V7.6", "M12.6 1.8L14.2 3.4L8.4 9.2L6.2 9.8L6.8 7.6Z"),
  "square.grid.2x2": s("M2.4 2.4H6.8V6.8H2.4ZM9.2 2.4H13.6V6.8H9.2ZM2.4 9.2H6.8V13.6H2.4ZM9.2 9.2H13.6V13.6H9.2Z"),
  "square.on.square": s("M6.4 5H12.6Q14 5 14 6.4V12.6Q14 14 12.6 14H6.4Q5 14 5 12.6V6.4Q5 5 6.4 5Z", "M3.2 11Q2 11 2 9.8V3.4Q2 2 3.4 2H9.8Q11 2 11 3.2"),
  "square.stack.3d.up": s("M8 1.8L14.4 5L8 8.2L1.6 5ZM1.6 8.2L8 11.4L14.4 8.2M1.6 11.2L8 14.4L14.4 11.2"),
  "stop.circle": [["s", CIRCLE], ["f", "M5.8 5.8H10.2V10.2H5.8Z"]],
  "stop.fill": f("M4 2.8H12Q13.2 2.8 13.2 4V12Q13.2 13.2 12 13.2H4Q2.8 13.2 2.8 12V4Q2.8 2.8 4 2.8Z"),
  "sun.max": s(DOT(8, 8, 2.8), "M8 1.2V2.8M8 13.2V14.8M1.2 8H2.8M13.2 8H14.8M3.2 3.2L4.3 4.3M11.7 11.7L12.8 12.8M12.8 3.2L11.7 4.3M4.3 11.7L3.2 12.8"),
  "terminal": s(FRAME, "M4.2 6L6.4 8L4.2 10M8 10.4H11.4"),
  "text.bubble": s(CHAT, "M5 6.2H11M5 8.8H9"),
  "text.word.spacing": s("M2 3.4H14M2 8H11.4Q13.8 8 13.8 10.2T11.4 12.4H8.4M10 10.6L8.2 12.4L10 14.2M2 12.4H5"),
  "trash": s("M2.2 4H13.8M6 4V2.2H10V4M3.6 4L4.4 14H11.6L12.4 4M6.6 6.8V11.2M9.4 6.8V11.2"),
  "uiwindow.split.2x1": s("M3.2 2H12.8Q14 2 14 3.2V12.8Q14 14 12.8 14H3.2Q2 14 2 12.8V3.2Q2 2 3.2 2ZM2 6H14M6 14V6"),
  "wifi.slash": [["s", "M1.6 6.4Q8 0.6 14.4 6.4M4 9Q8 5.4 12 9"], ["f", DOT(8, 12, 1.4)], ...SLASH],
  "wrench": s("M13.9 4.6A3.7 3.7 0 0 1 9.1 9.2L4.9 13.4A1.6 1.6 0 0 1 2.6 11.1L6.8 6.9A3.7 3.7 0 0 1 11.4 2.1L9.3 4.2L9.7 6.3L11.8 6.7Z"),
  "xmark": s("M3.4 3.4L12.6 12.6M12.6 3.4L3.4 12.6"),
}
const FILLED = new Set(["checkmark.square.fill", "stop.fill"])
const ready = new Map()

/** Names asked for that have no drawing; the browser check looks at it. */
export const missing = new Set()

/** Draws `name` in the middle of the box `x y w h`, `size` being the font size it goes with. */
export function drawIcon(c, name, x, y, w, h, size, color, weight) {
  let marks = ready.get(name)
  if (!marks) {
    let found = ICONS[name]
    if (!found) { missing.add(name); found = ICONS.circle }
    marks = found.map(([how, d]) => [how, new Path2D(d)])
    ready.set(name, marks)
  }
  const k = Math.min(size * (FILLED.has(name) ? 1.1 : 1.16), Math.max(w, h) * 1.1) / 16
  c.save()
  c.translate(x + w / 2 - 8 * k, y + h / 2 - 8 * k)
  c.scale(k, k)
  c.lineWidth = weight === 2 || weight === 3 ? 1.9 : weight === 1 ? 1.65 : 1.4
  c.lineCap = c.lineJoin = "round"
  c.strokeStyle = c.fillStyle = color
  for (const [how, path] of marks) {
    if (how === "f") c.fill(path)
    else if (how === "s") c.stroke(path)
    else { c.save(); c.strokeStyle = "#fff"; c.lineWidth = 1.7; c.stroke(path); c.restore() }
  }
  c.restore()
}
