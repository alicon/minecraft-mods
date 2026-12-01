import AppKit

struct Condition: Decodable, Sendable {
    let platform: String?
    let statusLabel: String
    let tone: String
    let problem: String
    let nextAction: String
}

struct Runner: Decodable, Sendable {
    let name: String
    let lanes: [Condition]
    let health: Condition?
}

struct WebState: Decodable, Sendable {
    let statusLabel: String
    let tone: String
    let atLogin: Bool?
    let detail: String
    let running: Bool
    let available: Bool
}

struct Fleet: Decodable, Sendable {
    let web: WebState
    let runners: [Runner]
    let runnerError: String?
}

struct MenuFailure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

@MainActor
final class MushroomMenu: NSObject, NSApplicationDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: 31)
    private let menu = NSMenu()
    private let dog = Bundle.main.url(forResource: "Mushroom", withExtension: "png").flatMap(NSImage.init(contentsOf:))
    private let script = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/MushroomQA/meta-supervisor/menu.py")
    private var snapshot: Fleet?
    private var timer: Timer?
    private var working = false
    private var problem: String?
    private var loggedStatus: String?

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu.autoenablesItems = false
        item.menu = menu
        render()
        update("snapshot")
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.update("snapshot") }
        }
    }

    private func color(_ tone: String) -> NSColor {
        switch tone {
        case "healthy": return .systemGreen
        case "waiting": return .systemOrange
        case "attention": return .systemRed
        default: return .systemGray
        }
    }

    private func icon(_ tone: String) -> NSImage {
        let dot = color(tone)
        let size = NSSize(width: 25, height: 18)
        let picture = NSImage(size: size, flipped: false) { [dog] _ in
            dog?.draw(in: NSRect(x: 0, y: 0, width: 18, height: 18))
            dot.setFill()
            NSBezierPath(ovalIn: NSRect(x: 19, y: 6, width: 6, height: 6)).fill()
            return true
        }
        picture.isTemplate = false
        return picture
    }

    @discardableResult
    private func row(_ title: String, command: String? = nil, enabled: Bool = true, hint: String? = nil) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: command == nil ? nil : #selector(performCommand(_:)), keyEquivalent: "")
        entry.target = self
        entry.representedObject = command
        entry.isEnabled = command != nil && enabled
        entry.toolTip = hint
        menu.addItem(entry)
        return entry
    }

    private func render() {
        menu.removeAllItems()
        let web = snapshot?.web
        let checks = snapshot?.runners.flatMap { $0.lanes + [$0.health].compactMap { $0 } } ?? []
        let tones = checks.map(\.tone) + [web?.tone ?? "idle"]
        let overall = problem == nil && snapshot?.runnerError == nil ?
            (["attention", "waiting", "idle", "healthy"].first { tones.contains($0) } ?? "idle") : "attention"
        let webLabel = web?.statusLabel ?? "Checking status"
        let faults = checks.filter { $0.tone == "attention" }.count
        item.button?.image = icon(overall)
        let summary = "Mushroom QA · Multiverse \(webLabel.lowercased()) · \(faults) need attention"
        item.button?.toolTip = summary
        item.button?.setAccessibilityLabel(summary)
        if loggedStatus != summary {
            loggedStatus = summary
            let line = "\(summary) · Menu item visible: \(item.isVisible)\n"
            FileHandle.standardOutput.write(Data(line.utf8))
        }

        row("Multiverse · \(webLabel)", hint: web?.detail)
        row("Open Multiverse", command: "open")
        row("Open Runner Control", command: "control")
        row(web?.running == true ? "Stop Multiverse" : "Start Multiverse",
            command: web?.running == true ? "stop" : "start", enabled: !working && web?.available == true)
        let login = row("Start Multiverse at Login", command: web?.atLogin == true ? "login-off" : "login-on",
                        enabled: !working && web?.available == true)
        login.state = web?.atLogin.map { $0 ? .on : .off } ?? .mixed
        if let problem { row(problem) }
        menu.addItem(.separator())
        row("QA runners")
        if let error = snapshot?.runnerError { row(error) }
        for runner in snapshot?.runners ?? [] {
            for check in runner.lanes + [runner.health].compactMap({ $0 }) {
                let entry = row("  \(check.platform ?? runner.name) · \(check.statusLabel)",
                                hint: "\(check.problem) \(check.nextAction)")
                let tone = color(check.tone)
                entry.image = NSImage(size: NSSize(width: 10, height: 10), flipped: false) { _ in
                    tone.setFill()
                    NSBezierPath(ovalIn: NSRect(x: 2, y: 2, width: 6, height: 6)).fill()
                    return true
                }
            }
        }
        menu.addItem(.separator())
        row("Refresh Status", command: "snapshot", enabled: !working)
        row("Quit Menu Bar Icon", command: "quit", enabled: !working)
    }

    @objc private func performCommand(_ sender: NSMenuItem) {
        guard let command = sender.representedObject as? String else { return }
        switch command {
        case "open", "control":
            let suffix = command == "control" ? "/#control" : "/"
            if let url = URL(string: "https://mushroommultiverse.com" + suffix) {
                NSWorkspace.shared.open(url)
            }
        case "quit": NSApp.terminate(nil)
        default: update(command)
        }
    }

    private func update(_ command: String) {
        guard !working else { return }
        working = true
        let script = self.script
        Task {
            let response = await Task.detached {
                do {
                    if command != "snapshot" { _ = try Self.run(command, script: script) }
                    let data = try Self.run("snapshot", script: script)
                    let decoder = JSONDecoder()
                    decoder.keyDecodingStrategy = .convertFromSnakeCase
                    return Result<Fleet, Error>.success(try decoder.decode(Fleet.self, from: data))
                } catch { return Result<Fleet, Error>.failure(error) }
            }.value
            working = false
            switch response {
            case .success(let data):
                snapshot = data
                problem = nil
            case .failure(let error):
                problem = (error.localizedDescription.split(separator: "\n").last.map(String.init) ?? "Status unavailable").prefix(120).description
            }
            render()
        }
    }

    nonisolated private static func run(_ command: String, script: URL) throws -> Data {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.arguments = [script.path, command]
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        if process.terminationStatus != 0 {
            throw MenuFailure(String(decoding: data, as: UTF8.self))
        }
        return data
    }
}

@main
struct MenuBarApp {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        let menu = MushroomMenu()
        app.setActivationPolicy(.accessory)
        app.delegate = menu
        app.run()
    }
}
