import AppKit
import ApplicationServices
import ScreenCaptureKit

#if !MUSHROOM_WINDOW_TEST
@main
#endif
@MainActor struct BedrockWindow {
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
        case "launch":
            guard args.count == 3 else { throw Failure("Missing the Blockintosh QA profile or build.") }
            try await launch(profile: args[1], build: args[2])
            return
        default: break
        }
        guard args.count >= 2, let pid = pid_t(args[1]), pid > 1 else { throw Failure("Missing game PID.") }
        // Initialize AppKit's WindowServer connection before creating a
        // desktop-independent ScreenCaptureKit filter in a LaunchAgent.
        NSApplication.shared.setActivationPolicy(.prohibited)
        guard NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.metalsharp.wine" else {
            throw Failure("Expected the Blockintosh Wine game process.")
        }
        let shareable = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        let possible = shareable.windows.filter {
            $0.owningApplication?.processID == pid && $0.windowLayer == 0 &&
            $0.title == "Minecraft" && $0.frame.width > 400
        }
        guard possible.count == 1, let window = possible.first else { throw Failure("One visible Minecraft window is required.") }
        switch args[0] {
        case "capture":
            guard args.count == 3 else { throw Failure("Missing capture output path.") }
            let config = SCStreamConfiguration()
            let scale = min(2.0, 2400.0 / window.frame.width)
            config.width = Int(window.frame.width * scale)
            config.height = Int(window.frame.height * scale)
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            let frame = try await SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
            guard let data = NSBitmapImageRep(cgImage: frame).representation(
                using: .jpeg, properties: [.compressionFactor: 0.88]
            ) else { throw Failure("Could not encode the Minecraft evidence image.") }
            try data.write(to: URL(fileURLWithPath: args[2]), options: .atomic)
        case "click", "key":
            guard !isForeground(pid) else {
                throw Failure("The retail client is in the foreground. Waiting for it to return to the background.")
            }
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
            guard !isForeground(pid) else { throw Failure("The retail client took focus during targeted input.") }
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

    static func prepareLaunch(profile: String, build: String, profileSelected: () -> Bool,
                              labels: () -> [String], select: (String) -> Bool) async throws {
        func ensureSelected(_ action: String, failure: Failure, isSelected: () -> Bool) async throws {
            if isSelected() { return }
            guard select(action) else { throw failure }
            for _ in 0..<8 {
                try await Task.sleep(for: .milliseconds(250))
                if isSelected() { return }
            }
            throw failure
        }

        // Blockintosh remembers a separate build for each profile.
        let profileFailure = Failure("Blockintosh could not verify the configured QA profile.")
        try await ensureSelected("Switch to \(profile)", failure: profileFailure, isSelected: profileSelected)
        let shownBuild = "selected build[ ,\\n]+" + NSRegularExpression.escapedPattern(for: build) + "(?:[ ,\\n]|$)"
        let buildFailure = Failure("Blockintosh could not verify the configured retail build.")
        try await ensureSelected("Select \(build)", failure: buildFailure) {
            labels().contains { $0.range(of: shownBuild, options: [.regularExpression, .caseInsensitive]) != nil }
        }
        guard profileSelected() else { throw profileFailure }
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
        var switchedToPlay = false
        for _ in 0..<14 {
            if !controls(kAXHelpAttribute, launchHelp).isEmpty { break }
            let nav = controls(kAXIdentifierAttribute, "gamecontroller")
            if !switchedToPlay, nav.count == 1 {
                switchedToPlay = AXUIElementPerformAction(nav[0], kAXPressAction as CFString) == .success
            }
            try await Task.sleep(for: .milliseconds(500))
        }
        guard controls(kAXHelpAttribute, launchHelp).count == 1 else {
            throw Failure("Blockintosh's Play view is unavailable.")
        }
        try await prepareLaunch(profile: profile, build: build, profileSelected: {
            let rows = entries(root)
            let profileMenu = rows.filter { row in
                let role = attribute(row, kAXRoleAttribute) as? String ?? ""
                let id = attribute(row, kAXIdentifierAttribute) as? String ?? ""
                return (["AXPopUpButton", "AXMenuButton"].contains(role) || (role == "AXButton" && id == "chevron.down"))
                    && [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].contains { key in
                        (attribute(row, key) as? String) == profile
                    }
            }
            if !profileMenu.isEmpty { return profileMenu.count == 1 }
            let selected = rows.filter { (attribute($0, kAXTitleAttribute) as? String) == "Selected profile" }
            return selected.count == 1 && (attribute(selected[0], kAXValueAttribute) as? String) == profile
        }, labels: {
            entries(root).flatMap { row in
                [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].compactMap { key in
                    attribute(row, key) as? String
                }
            }
        }, select: { help in
            let matches = controls(kAXHelpAttribute, help)
            return matches.count == 1 && AXUIElementPerformAction(matches[0], kAXPressAction as CFString) == .success
        })
        let buttons = controls(kAXHelpAttribute, launchHelp)
        guard buttons.count == 1 else { throw Failure("Blockintosh's Play view is unavailable.") }
        guard AXUIElementPerformAction(buttons[0], kAXPressAction as CFString) == .success
        else { throw Failure("Blockintosh did not accept the Play action.") }
    }
}

struct Failure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
