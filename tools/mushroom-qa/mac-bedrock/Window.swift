import AppKit
import ApplicationServices
import ScreenCaptureKit
import Vision

struct Word: Encodable {
    let text: String
    let x: Double
    let y: Double
}

@main @MainActor struct BedrockWindow {
    static func idle() -> Double {
        CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .init(rawValue: UInt32.max)!)
    }

    static func isForeground(_ pid: pid_t) -> Bool {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }

    static func main() async {
        do { try await run(Array(CommandLine.arguments.dropFirst())) }
        catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    static func run(_ args: [String]) async throws {
        switch args.first {
        case "permissions":
            print("\(AXIsProcessTrusted() && CGPreflightPostEventAccess()) \(CGPreflightScreenCaptureAccess())")
            return
        case "request-access":
            let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
            _ = CGRequestScreenCaptureAccess()
            return
        case "idle":
            print(idle())
            return
        case "launch":
            guard args.count == 3, idle() >= 90 else { throw Failure("Waiting for the desktop to be idle.") }
            try await launch(profile: args[1], build: args[2])
            return
        default: break
        }
        guard args.count >= 2, let pid = pid_t(args[1]), pid > 1 else { throw Failure("Missing game PID.") }
        // Initialize AppKit's WindowServer connection before creating a
        // desktop-independent ScreenCaptureKit filter in a LaunchAgent.
        NSApplication.shared.setActivationPolicy(.prohibited)
        if args[0] == "activate" {
            guard idle() >= 90, let game = NSRunningApplication(processIdentifier: pid),
                  game.bundleIdentifier == "com.metalsharp.wine" else { throw Failure("Waiting for the desktop to be idle.") }
            let previous = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
            if previous != pid && !game.activate() { throw Failure("Cannot focus the Minecraft client.") }
            print(previous)
            return
        }
        if args[0] == "restore-focus" {
            if args.count == 3, let previous = pid_t(args[2]), previous > 1, previous != pid,
               isForeground(pid), idle() >= 5 {
                NSRunningApplication(processIdentifier: previous)?.activate()
            }
            return
        }
        let shareable = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let possible = shareable.windows.filter {
            $0.owningApplication?.processID == pid && $0.windowLayer == 0 &&
            $0.title == "Minecraft" && $0.frame.width > 400
        }
        guard possible.count == 1, let window = possible.first else { throw Failure("One visible Minecraft window is required.") }
        switch args[0] {
        case "read":
            let config = SCStreamConfiguration()
            config.width = Int(window.frame.width)
            config.height = Int(window.frame.height)
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            let frame = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
            let request = VNRecognizeTextRequest()
            // The accurate recognizer can spend the whole probe compiling its model.
            // Menus and the coordinate HUD have short labels and fixed lettering.
            request.recognitionLevel = .fast
            request.usesCPUOnly = true
            request.usesLanguageCorrection = false
            request.recognitionLanguages = ["en-US"]
            try VNImageRequestHandler(cgImage: frame).perform([request])
            if args.count == 3 {
                guard let data = NSBitmapImageRep(cgImage: frame).representation(using: .jpeg, properties: [.compressionFactor: 0.65])
                else { throw Failure("Could not encode the Minecraft evidence image.") }
                try data.write(to: URL(fileURLWithPath: args[2]), options: .atomic)
            }
            let words = (request.results ?? []).compactMap { row -> Word? in
                guard let text = row.topCandidates(1).first?.string else { return nil }
                return Word(text: text, x: row.boundingBox.midX, y: 1 - row.boundingBox.midY)
            }
            FileHandle.standardOutput.write(try JSONEncoder().encode(words))
        case "click", "key":
            guard isForeground(pid), idle() >= 5 else { throw Failure("Desktop use detected. QA yielded.") }
            let source = CGEventSource(stateID: .privateState)
            if args[0] == "click", args.count == 4,
               let x = Double(args[2]), let y = Double(args[3]), (0...1).contains(x), (0...1).contains(y) {
                let point = CGPoint(x: window.frame.minX + x * window.frame.width,
                                    y: window.frame.minY + y * window.frame.height)
                for type in [CGEventType.leftMouseDown, .leftMouseUp] {
                    CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point,
                            mouseButton: .left)?.postToPid(pid)
                    try await Task.sleep(for: .milliseconds(130))
                }
            } else if args[0] == "key", args.count == 3,
                      let key = ["a": 0, "s": 1, "d": 2, "w": 13, "e": 14, "escape": 53][args[2]] {
                CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: true)?.postToPid(pid)
                try await Task.sleep(for: .milliseconds(key == 14 || key == 53 ? 160 : 450))
                CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: false)?.postToPid(pid)
            } else { throw Failure("Unsupported game input.") }
        default: throw Failure("Unknown window action.")
        }
    }

    static func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(item, name as CFString, &value) == .success ? value : nil
    }

    static func entries(_ item: AXUIElement, depth: Int = 0) -> [AXUIElement] {
        guard depth < 10 else { return [] }
        let children = attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
        return [item] + children.flatMap { entries($0, depth: depth + 1) }
    }

    static func launch(profile: String, build: String) async throws {
        let url = URL(fileURLWithPath: "/Applications/Blockintosh.app")
        let options = NSWorkspace.OpenConfiguration()
        options.activates = false
        let app = try await NSWorkspace.shared.openApplication(at: url, configuration: options)
        let root = AXUIElementCreateApplication(app.processIdentifier)
        func controls(_ key: String, _ value: String) -> [AXUIElement] {
            entries(root).filter { (attribute($0, key) as? String) == value }
        }
        let launchHelp = "Launch the selected Minecraft build"
        if controls(kAXHelpAttribute, launchHelp).isEmpty {
            let nav = controls(kAXIdentifierAttribute, "gamecontroller")
            guard nav.count == 1, AXUIElementPerformAction(nav[0], kAXPressAction as CFString) == .success else {
                throw Failure("Blockintosh's Play view is unavailable.")
            }
            try await Task.sleep(for: .milliseconds(750))
        }
        let profileMenu = entries(root).contains {
            (attribute($0, kAXRoleAttribute) as? String) == "AXPopUpButton" &&
            (attribute($0, kAXValueAttribute) as? String) == profile
        }
        let selected = controls(kAXTitleAttribute, "Selected profile")
        let correctProfile = profileMenu || (selected.count == 1 && (attribute(selected[0], kAXValueAttribute) as? String) == profile)
        let shownBuild = "selected build[ ,\\n]+" + NSRegularExpression.escapedPattern(for: build) + "(?:[ ,\\n]|$)"
        let correctBuild = entries(root).contains { row in
            [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].contains { key in
                let text = attribute(row, key) as? String ?? ""
                return text.range(of: shownBuild, options: [.regularExpression, .caseInsensitive]) != nil
            }
        }
        let buttons = controls(kAXHelpAttribute, launchHelp)
        guard idle() >= 5, correctProfile, correctBuild, buttons.count == 1,
              AXUIElementPerformAction(buttons[0], kAXPressAction as CFString) == .success else {
            throw Failure("Select the configured QA profile and retail build in Blockintosh before retrying.")
        }
    }
}

struct Failure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
