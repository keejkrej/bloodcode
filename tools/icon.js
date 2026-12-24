// Draws the app's icon, web/page/icon.svg, as a PNG on a Mac:
//   osascript -l JavaScript tools/icon.js mac|full|plain OUT.png PIXELS
// mac leaves the margin of Mac icons, full is a square without corners for iOS.
ObjC.import('AppKit')
function run([kind, out, pixels]) {
  const n = Number(pixels), edge = kind === 'mac' ? n * 100 / 1024 : 0, alpha = kind !== 'full'
  let svg = $.NSString.stringWithContentsOfFileEncodingError('web/page/icon.svg', 4, null).js
  if (kind === 'full') svg = svg.replace(/<rect x=[^>]*>/, '').replace(' rx="23"', '')
  const image = $.NSImage.alloc.initWithData($(svg).dataUsingEncoding(4))
  if (!image.js || !image.isValid) throw new Error('could not read web/page/icon.svg')
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, n, n, 8, alpha ? 4 : 3, alpha, false, $.NSDeviceRGBColorSpace, 0, 32)
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep))
  image.drawInRectFromRectOperationFraction($.NSMakeRect(edge, edge, n - 2 * edge, n - 2 * edge), $.NSZeroRect, 2, 1)
  $.NSGraphicsContext.currentContext.flushGraphics
  if (!rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(out, true)) throw new Error('could not write ' + out)
}
