// Draws an SVG file as a PNG of 1024 pixels: draw-icon.swift <svg> <png> opaque|clear
// An opaque icon has no alpha channel, because the App Store refuses one in the light icon.
import AppKit

let arguments = CommandLine.arguments
let side = 1024
guard arguments.count == 4, let image = NSImage(contentsOfFile: arguments[1]), let space = CGColorSpace(name: CGColorSpace.sRGB) else {
    fatalError("Usage: draw-icon.swift <svg> <png> opaque|clear")
}
let alpha: CGImageAlphaInfo = arguments[3] == "opaque" ? .noneSkipLast : .premultipliedLast
guard let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: alpha.rawValue) else {
    fatalError("No drawing context")
}
NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
image.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
guard let drawn = context.makeImage(), let png = NSBitmapImageRep(cgImage: drawn).representation(using: .png, properties: [:]) else {
    fatalError("No image")
}
try png.write(to: URL(fileURLWithPath: arguments[2]))
