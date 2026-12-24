// Draws the app's own mark, a drop over a prompt line, as android/res/drawable/mark.xml has it.
// Run once after changing it: swift mobile/ios/icon.swift mobile/ios/App/Assets.xcassets/AppIcon.appiconset/icon.png
import CoreGraphics
import Foundation
import ImageIO

let size = 1024
let c = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGColor { CGColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: 1) }
c.setFillColor(color(0, 0, 0))
c.fill(CGRect(x: 0, y: 0, width: size, height: size))
// Android shows the middle 72 of the 108 units, so that is the whole of this picture.
c.scaleBy(x: CGFloat(size) / 72, y: -CGFloat(size) / 72)
c.translateBy(x: -18, y: -90)
c.setFillColor(color(229, 56, 59))
c.move(to: CGPoint(x: 54, y: 28))
c.addCurve(to: CGPoint(x: 68, y: 56), control1: CGPoint(x: 62, y: 40), control2: CGPoint(x: 68, y: 47))
c.addArc(center: CGPoint(x: 54, y: 56), radius: 14, startAngle: 0, endAngle: .pi, clockwise: false)
c.addCurve(to: CGPoint(x: 54, y: 28), control1: CGPoint(x: 40, y: 47), control2: CGPoint(x: 46, y: 40))
c.fillPath()
c.setFillColor(color(245, 245, 245))
c.fill(CGRect(x: 42, y: 76, width: 24, height: 4))
let out = CGImageDestinationCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(out, c.makeImage()!, nil)
exit(CGImageDestinationFinalize(out) ? 0 : 1)
