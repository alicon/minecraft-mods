import CoreGraphics
import Foundation
import ImageIO
import Vision

func readScreen(_ path: String) throws -> [String] {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let canvas = CGContext(
            data: nil, width: image.width * 2, height: image.height * 2,
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
          )
    else { throw CocoaError(.fileReadCorruptFile) }

    // Upscale the 480-line capture before asking Vision to recognize Minecraft's pixel font.
    canvas.interpolationQuality = .none
    canvas.draw(image, in: CGRect(x: 0, y: 0, width: canvas.width, height: canvas.height))
    guard let scaled = canvas.makeImage() else { throw CocoaError(.coderInvalidValue) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesCPUOnly = true
    request.recognitionLanguages = ["en-US"]
    request.customWords = ["Minecraft", "Realms", "Mushroom", "Bedrock", "Switch", "Yorkie"]
    let handler = VNImageRequestHandler(cgImage: scaled)
    try handler.perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
}

if CommandLine.arguments.count == 2 {
    print(try readScreen(CommandLine.arguments[1]).joined(separator: "\n"))
} else {
    while let path = readLine() {
        let result = (try? readScreen(path)) ?? []
        let line = try JSONEncoder().encode(result)
        FileHandle.standardOutput.write(line + Data([10]))
    }
}
