import CoreGraphics
import Foundation
import ImageIO
import Vision

struct ScreenObservation: Encodable {
    let lines: [String]
    let black: Bool
    var targets: [TextTarget]? = nil
}

struct TextTarget: Encodable {
    let text: String
    let x: Double
    let y: Double
}

func readScreen(_ path: String, measureSignal: Bool = false, accelerated: Bool = false,
                layout: Bool = false) throws -> ScreenObservation {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let canvas = CGContext(
            data: nil, width: image.width * 2, height: image.height * 2,
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
          )
    else { throw CocoaError(.fileReadCorruptFile) }

    // Enlarge Minecraft's pixel font before recognition.
    canvas.interpolationQuality = .none
    canvas.draw(image, in: CGRect(x: 0, y: 0, width: canvas.width, height: canvas.height))
    guard let scaled = canvas.makeImage() else { throw CocoaError(.coderInvalidValue) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    if !accelerated { request.usesCPUOnly = true }
    request.recognitionLanguages = ["en-US"]
    request.customWords = ["Minecraft", "Realms", "Mushroom", "Bedrock", "Switch", "Yorkie"]
    let handler = VNImageRequestHandler(cgImage: scaled)
    try handler.perform([request])
    let targets = (request.results ?? []).compactMap { observation -> TextTarget? in
        guard let text = observation.topCandidates(1).first?.string else { return nil }
        return TextTarget(text: text, x: observation.boundingBox.midX, y: 1 - observation.boundingBox.midY)
    }
    let lines = targets.map(\.text)
    let black = measureSignal && lines.isEmpty && isBlack(image)
    return ScreenObservation(lines: lines, black: black, targets: layout ? targets : nil)
}

func isBlack(_ image: CGImage) -> Bool {
    let width = 32, height = 18
    guard let canvas = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
    ), let data = canvas.data else { return false }
    canvas.interpolationQuality = .high
    canvas.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    let pixels = data.bindMemory(to: UInt8.self, capacity: width * height)
    return (0..<(width * height)).allSatisfy { pixels[$0] <= 16 }
}

let arguments = CommandLine.arguments.dropFirst()
let detailed = arguments.contains("--observe")
let accelerated = arguments.contains("--accelerated")
let layout = arguments.contains("--layout")
if CommandLine.arguments.count == 2 && !detailed && !accelerated {
    print(try readScreen(CommandLine.arguments[1]).lines.joined(separator: "\n"))
} else {
    let encoder = JSONEncoder()
    while let path = readLine() {
        let result = (try? readScreen(path, measureSignal: detailed, accelerated: accelerated, layout: layout))
            ?? ScreenObservation(lines: [], black: false)
        let line = try detailed ? encoder.encode(result) : encoder.encode(result.lines)
        FileHandle.standardOutput.write(line + Data([10]))
    }
}
