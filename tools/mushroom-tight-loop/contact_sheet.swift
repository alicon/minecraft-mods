// contact_sheet <out.png> <cols> <cellWidth> <img1> <img2> ... : tiles images into one PNG with index labels.
import AppKit
let a = CommandLine.arguments
guard a.count > 4, let cols = Int(a[2]), let cw = Double(a[3]) else { print("usage"); exit(2) }
let paths = Array(a[4...])
let imgs = paths.compactMap { NSImage(contentsOfFile: $0) }
guard let first = imgs.first else { exit(1) }
let ch = cw * Double(first.size.height / first.size.width)
let rows = (imgs.count + cols - 1) / cols
let size = NSSize(width: cw * Double(cols), height: ch * Double(rows))
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.black.setFill(); NSRect(origin: .zero, size: size).fill()
for (i, img) in imgs.enumerated() {
    let r = i / cols, c = i % cols
    let rect = NSRect(x: Double(c) * cw, y: size.height - Double(r + 1) * ch, width: cw, height: ch)
    img.draw(in: rect)
    let label = (paths[i] as NSString).lastPathComponent.replacingOccurrences(of: "95-deep-", with: "#").replacingOccurrences(of: ".png", with: "")
    (label as NSString).draw(at: NSPoint(x: rect.minX + 4, y: rect.minY + 4), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 14), .foregroundColor: NSColor.yellow, .backgroundColor: NSColor.black])
}
NSGraphicsContext.restoreGraphicsState()

// Both public reviewers render the same frames. Share storage only after comparing the
// rendered PNG with an independent snapshot, so a later review can replace either file.
func publish(_ png: Data, to output: URL) throws {
    let folder = output.deletingLastPathComponent()
    let viewer = folder.deletingLastPathComponent()
    let peers = ["tight-loop": "deep-record", "deep-record": "tight-loop"]
    if folder.lastPathComponent == "sheets", let peer = peers[viewer.lastPathComponent] {
        let source = viewer.deletingLastPathComponent().appendingPathComponent(peer)
            .appendingPathComponent("sheets").appendingPathComponent(output.lastPathComponent)
        let temp = folder.appendingPathComponent("." + UUID().uuidString)
        if source.resolvingSymlinksInPath() == source.standardizedFileURL,
           clonefile(source.path, temp.path, UInt32(CLONE_NOFOLLOW)) == 0 {
            defer { try? FileManager.default.removeItem(at: temp) }
            if (try? Data(contentsOf: temp)) == png, rename(temp.path, output.path) == 0 { return }
        }
    }
    try png.write(to: output, options: .atomic)
}

// The backing is solid black. Drop the redundant alpha channel after drawing so row edges blend identically.
rep.hasAlpha = false
try publish(rep.representation(using: .png, properties: [:])!, to: URL(fileURLWithPath: a[1]))
