import AppKit
import SwiftUI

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

struct QALoopState: Codable, Sendable {
    let appStartedAt: String?
    let available: Bool
    let enabled: Bool
    let statusLabel: String
}

struct WatcherBudget: Decodable, Sendable {
    let dailyUsd: Double
    let spentUsd: Double
    let lookCeilingUsd: Double
    let phase: String

    var status: String {
        switch phase {
        case "paused": "OpenAI API calls paused"
        case "looks-only": "Fast looks only"
        default: "Available"
        }
    }
}

struct PrivateTeammateState: Decodable, Sendable {
    let statusLabel: String
    let detail: String?
    let joinRequirement: String
    let owner: String?
    let lumber: Bool?
    let observe: Bool?
    let supervised: Bool?
    let canDemo: Bool?
    let demoStatus: String?
    let approval: String?
    let run: String?
    let canStart: Bool
    let canStop: Bool
}

struct Fleet: Decodable, Sendable {
    let web: WebState
    let qa: QALoopState?
    let runners: [Runner]
    let watcherBudget: WatcherBudget?
    let runnerError: String?
    let teammate: PrivateTeammateState?
}

struct MenuFailure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

@MainActor
final class MushroomMenu: NSObject, NSApplicationDelegate, NSWindowDelegate, ObservableObject {
    private let item = NSStatusBar.system.statusItem(withLength: 31)
    private let menu = NSMenu()
    private let dog = Bundle.main.url(forResource: "Mushroom", withExtension: "png").flatMap(NSImage.init(contentsOf:))
    private let script = Bundle.main.url(forResource: "menu", withExtension: "py")
    @Published private(set) var snapshot: Fleet?
    @Published private(set) var problem: String?
    @Published private(set) var working = false
    @Published var showMenuBarIcon = true {
        didSet {
            UserDefaults.standard.set(showMenuBarIcon, forKey: "showMenuBarIcon")
            item.isVisible = showMenuBarIcon
            render()
        }
    }
    private var timer: Timer?
    private var settingsWindow: NSWindow?
    private var demoWorking = false
    private var loggedStatus: String?
    private var confirmedStart: String?

    func applicationDidFinishLaunching(_ notification: Notification) {
        UserDefaults.standard.register(defaults: ["showMenuBarIcon": true])
        showMenuBarIcon = UserDefaults.standard.bool(forKey: "showMenuBarIcon")
        menu.autoenablesItems = false
        item.menu = menu
        let mainMenu = NSMenu()
        let app = NSMenuItem()
        let commands = NSMenu()
        let settings = NSMenuItem(title: "Settings…", action: #selector(showSettings), keyEquivalent: ",")
        settings.target = self
        commands.addItem(settings)
        commands.addItem(.separator())
        commands.addItem(withTitle: "Quit Mushroom QA", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        app.submenu = commands
        mainMenu.addItem(app)
        NSApp.mainMenu = mainMenu
        render()
        update("qa-open")
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.update("snapshot") }
        }
        if !CommandLine.arguments.contains("--background") { showSettings() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showSettings()
        return false
    }

    @objc private func showSettings() {
        if settingsWindow == nil {
            let content = NSHostingController(rootView: MushroomSettings(model: self))
            let window = NSWindow(contentViewController: content)
            window.title = "Mushroom QA Settings"
            window.styleMask = [.titled, .closable, .miniaturizable]
            window.isReleasedWhenClosed = false
            window.delegate = self
            window.center()
            settingsWindow = window
        }
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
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
        let qa = snapshot?.qa
        let faults = checks.filter { $0.tone == "attention" }.count
        item.button?.image = icon(overall)
        let summary = "Mushroom QA · Multiverse \(webLabel.lowercased()) · \(faults) need attention"
        item.button?.toolTip = summary
        item.button?.setAccessibilityLabel(summary)
        let line = "\(summary) · Menu item visible: \(item.isVisible)"
        if loggedStatus != line {
            loggedStatus = line
            FileHandle.standardOutput.write(Data((line + "\n").utf8))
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
        row("QA loop · \(qa?.statusLabel ?? "Checking status")")
        row(qa?.enabled == true ? "Pause QA Loop" : "Start QA Loop",
            command: qa?.enabled == true ? "qa-stop" : "qa-start", enabled: !working && qa?.available == true)
        if let teammate = snapshot?.teammate {
            row("Private Bedrock QA · \(teammate.statusLabel)", hint: teammate.detail ?? teammate.joinRequirement)
            if teammate.canStop {
                row("Stop Private Bedrock QA", command: "teammate-stop", enabled: !working)
            } else {
                row(teammate.supervised == true ? "Start Supervised QA…" : "Start Private Bedrock QA…",
                    command: "teammate-start", enabled: !working && teammate.canStart)
            }
            if teammate.canDemo == true || demoWorking {
                row(demoWorking ? "Running Scripted QA Owner…" : "Run Scripted QA Owner Demo",
                    command: "teammate-demo", enabled: !demoWorking && !working && teammate.canDemo == true)
            } else if let demoStatus = teammate.demoStatus {
                row(demoStatus)
            }
            if teammate.canStop { row(teammate.joinRequirement) }
        }
        let mute = row("Mute Test Games", command: "mute-toggle")
        mute.state = FileManager.default.fileExists(atPath: Self.muteFlag.path) ? .on : .off
        let chief = row("Chief of Staff Session", command: "chief-toggle")
        chief.state = FileManager.default.fileExists(atPath: Self.chiefOff.path) ? .off : .on
        for field in Self.chiefFields {
            let parent = row("Chief " + field.lowercased() + " · " + chiefValue(field))
            parent.isEnabled = true
            let choices = NSMenu()
            for value in chiefChoices(field) {
                let entry = choices.addItem(withTitle: value, action: #selector(selectChief(_:)), keyEquivalent: "")
                entry.target = self
                entry.representedObject = [field, value]
                entry.state = chiefValue(field) == value ? .on : .off
            }
            parent.submenu = choices
        }
        let inferenceMenu = row("Inference harness · " + inferenceValue("Harness"))
        inferenceMenu.isEnabled = true
        let inferenceChoicesMenu = NSMenu()
        for value in inferenceChoices("Harness") {
            let entry = inferenceChoicesMenu.addItem(withTitle: value, action: #selector(selectInference(_:)), keyEquivalent: "")
            entry.target = self
            entry.representedObject = ["Harness", value]
            entry.state = inferenceValue("Harness") == value ? .on : .off
        }
        inferenceMenu.submenu = inferenceChoicesMenu
        row("Strategy")
        for (name, label) in Self.strategies {
            row("  \(label)", command: "strategy:\(name)").state = Self.strategy() == name ? .on : .off
        }
        let trialMix = row("Trial mix")
        trialMix.isEnabled = true
        let trialMixChoices = NSMenu()
        for (name, label) in Self.trialMixes {
            let entry = trialMixChoices.addItem(withTitle: label, action: #selector(performCommand(_:)), keyEquivalent: "")
            entry.target = self
            entry.representedObject = "trial-mix:\(name)"
            entry.state = Self.trialMix() == name ? .on : .off
        }
        trialMix.submenu = trialMixChoices
        row("Avatar control")
        for (name, label) in Self.avatarPolicies {
            row("  \(label)", command: "avatar:\(name)").state = Self.avatarPolicy() == name ? .on : .off
        }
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
        row("Settings…", command: "settings")
        if let qa, problem == nil, item.isVisible, CommandLine.arguments.contains("--background"),
           qa.enabled, qa.available, qa.statusLabel == "Running",
           let start = qa.appStartedAt, start != confirmedStart {
            // One receipt per app session, only after the background menu displayed the running loop.
            let file = Self.qaHome.appendingPathComponent("menu-bar/qa-running.json")
            let encoder = JSONEncoder()
            encoder.keyEncodingStrategy = .convertToSnakeCase
            do {
                try encoder.encode(qa).write(to: file, options: .atomic)
                confirmedStart = start
            } catch {
                NSLog("Could not record the QA menu start: %@", error.localizedDescription)
            }
        }
    }

    static let qaHome = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("MushroomQA")
    static let muteFlag = qaHome.appendingPathComponent("mute-games")
    // The chief-of-staff keeper (launchd) keeps an iTerm Claude session open unless this file exists.
    static let chiefOff = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("MushroomQA/chief-of-staff-off")

    static let chiefFields = ["Harness", "Model", "Effort"]
    static let chiefFile = chiefOff.deletingLastPathComponent().appendingPathComponent("chief-of-staff/profile.json")
    static let agyModels = [
        "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen",
        "claude-opus-5-5", "claude-sonnet-5-5", "gemini-pro-orchestrator-neon",
    ]
    static let persistentChiefModel = "gpt-6.3-astra"
    static let codexModels = ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"]
    private var chiefProfile: [String: String] {
        guard let data = try? Data(contentsOf: Self.chiefFile) else { return [:] }
        return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
    }
    func chiefValue(_ field: String) -> String {
        let profile = chiefProfile
        let harness = profile["Harness"] ?? "Claude"
        return field == "Harness" ? harness : profile[harness + " " + field] ?? "Default"
    }
    func chiefChoices(_ field: String) -> [String] {
        let harness = chiefValue("Harness")
        switch field {
        case "Harness": return ["Claude", "Codex", "Antigravity"]
        case "Model":
            switch harness {
            case "Codex": return ["Default", Self.persistentChiefModel] + Self.codexModels
            case "Antigravity": return ["Default"] + Self.agyModels
            default: return ["Default", "opus", "sonnet"]
            }
        default:
            let levels = ["Default", "low", "medium", "high", "xhigh", "max"]
            guard harness == "Codex" else { return levels }
            return levels + ["ultra"] + (chiefValue("Model") == Self.persistentChiefModel ? ["persistent"] : [])
        }
    }
    @objc private func selectChief(_ sender: NSMenuItem) {
        guard let pair = sender.representedObject as? [String] else { return }
        setChief(pair[0], pair[1])
    }
    func setChief(_ field: String, _ value: String) {
        guard chiefValue(field) != value else { return }
        var profile = chiefProfile
        let harness = profile["Harness"] ?? "Claude"
        profile[field == "Harness" ? field : harness + " " + field] = value
        // The keeper sees each write immediately. Never launch a different model with Astra-only effort.
        if field == "Model", harness == "Codex", value != Self.persistentChiefModel,
           profile["Codex Effort"] == "persistent" {
            profile.removeValue(forKey: "Codex Effort")
        }
        do {
            try FileManager.default.createDirectory(at: Self.chiefFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(profile).write(to: Self.chiefFile, options: .atomic)
        } catch { problem = error.localizedDescription }
        objectWillChange.send()
        render()
    }

    // Shared inference harness configuration read by Tight Loop, providers (coach/observer/incidents/scout),
    // strategy research, convergence/bet-factory, and watcher slow/sleep brains.
    static let inferenceFile = chiefOff.deletingLastPathComponent().appendingPathComponent("inference.json")
    private var inferenceSettings: [String: String] {
        guard let data = try? Data(contentsOf: Self.inferenceFile),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        var out: [String: String] = [:]
        for (k, v) in object {
            if let text = v as? String { out[k] = text }
        }
        return out
    }
    func inferenceValue(_ field: String) -> String {
        let config = inferenceSettings
        let raw = (config["harness"] ?? "default").lowercased()
        let harness = raw == "agy" || raw == "antigravity" ? "Antigravity" : (raw == "codex" ? "Codex" : "Default")
        if field == "Harness" { return harness }
        let prefix = harness == "Antigravity" ? "agy_" : "codex_"
        return config[prefix + field.lowercased()] ?? "Default"
    }
    func inferenceChoices(_ field: String) -> [String] {
        let harness = inferenceValue("Harness")
        switch field {
        case "Harness": return ["Default", "Antigravity", "Codex"]
        case "Model":
            return ["Default"] + (harness == "Antigravity" ? Self.agyModels : Self.codexModels)
        default:
            return ["Default", "low", "medium", "high", "xhigh", "max"] + (harness == "Codex" ? ["ultra"] : [])
        }
    }
    @objc private func selectInference(_ sender: NSMenuItem) {
        guard let pair = sender.representedObject as? [String] else { return }
        setInference(pair[0], pair[1])
    }
    func setInference(_ field: String, _ value: String) {
        guard inferenceValue(field) != value else { return }
        var config: [String: Any] = [:]
        if let data = try? Data(contentsOf: Self.inferenceFile),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            config = object
        }
        if field == "Harness" {
            config["harness"] = value == "Antigravity" ? "agy" : value.lowercased()
        } else {
            let prefix = inferenceValue("Harness") == "Antigravity" ? "agy_" : "codex_"
            let key = prefix + field.lowercased()
            if value == "Default" {
                config.removeValue(forKey: key)
            } else {
                config[key] = value
            }
        }
        do {
            try FileManager.default.createDirectory(at: Self.inferenceFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            let encoded = try JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys])
            try encoded.write(to: Self.inferenceFile, options: .atomic)
        } catch { problem = error.localizedDescription }
        objectWillChange.send()
        render()
    }

    // The QA application’s trial judgment phase reads this every 15 s: how many headless
    // fix workers look at finished trials at once. More strategies can join this list.
    static let strategyFile = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("MushroomQA/strategy.json")
    static let strategies: [(String, String)] = [
        ("tight-loop-one", "Tight loop · one at a time"),
        ("tight-loop-fleet", "Tight loop · whole fleet"),
        ("off", "Watch only"),
    ]
    static let trialMixes: [(String, String)] = [
        ("noelle-first", "Noelle first · 75% creative"),
        ("balanced", "Balanced · 65% creative"),
        ("bug-hunter", "Bug hunter · 85% creative"),
        ("dragon-push", "Survival focus · 20% creative"),
    ]

    static func strategySettings() -> [String: Any] {
        guard let data = try? Data(contentsOf: strategyFile),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return object
    }

    static func strategy() -> String {
        guard let name = strategySettings()["strategy"] as? String,
              strategies.contains(where: { $0.0 == name }) else { return "tight-loop-one" }
        return name
    }

    static func trialMix() -> String {
        guard let name = strategySettings()["trial_mix"] as? String,
              trialMixes.contains(where: { $0.0 == name }) else { return "noelle-first" }
        return name
    }

    func setStrategy(_ name: String) {
        updateStrategySettings("strategy", name)
    }

    func setTrialMix(_ name: String) {
        updateStrategySettings("trial_mix", name)
    }

    private func updateStrategySettings(_ key: String, _ value: String) {
        var settings = Self.strategySettings()
        settings[key] = value
        do {
            try JSONSerialization.data(withJSONObject: settings).write(to: Self.strategyFile, options: .atomic)
        } catch { problem = error.localizedDescription }
        objectWillChange.send()
        render()
    }

    // Who steers the test player. The deep-dive launcher reads this before every trial. "hybrid" adds the campaign
    // coach (Codex, ChatGPT plan) and Jev (fast choices on OpenRouter credit, shared ledger jev-spend.json); when the
    // credit runs out Jev stands down and rules choose.
    static let avatarFile = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("MushroomQA/avatar-policy.json")
    static let jevSpendFile = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("MushroomQA/jev-spend.json")
    static let avatarPolicies: [(String, String)] = [
        ("search", "Search · tune the AI mix trial by trial"),
        ("hybrid", "AI control"),
        ("alternate", "Mix · AI and rules take turns"),
        ("rules", "Rules only"),
    ]

    static func avatarPolicy() -> String {
        guard let data = try? Data(contentsOf: avatarFile),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let name = object["policy"] as? String,
              avatarPolicies.contains(where: { $0.0 == name }) else { return "search" }
        return name
    }

    static func jevSpendLabel() -> String {
        guard let data = try? Data(contentsOf: jevSpendFile),
              let ledger = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let spent = ledger["spentUsd"] as? Double,
              let cap = ledger["capUsd"] as? Double else { return "No recorded spend" }
        return String(format: "$%.2f of $%.2f", spent, cap)
    }

    func setAvatarPolicy(_ name: String) {
        if let data = try? JSONSerialization.data(withJSONObject: ["policy": name]) {
            try? data.write(to: Self.avatarFile, options: .atomic)
        }
        objectWillChange.send()
        render()
    }

    @objc private func performCommand(_ sender: NSMenuItem) {
        guard let command = sender.representedObject as? String else { return }
        run(command)
    }

    func run(_ command: String) {
        switch command {
        case "open", "control":
            let suffix = command == "control" ? "/#control" : "/"
            if let url = URL(string: "https://mushroommultiverse.com" + suffix) {
                NSWorkspace.shared.open(url)
            }
        case "settings": showSettings()
        case "teammate-start":
            guard let teammate = snapshot?.teammate, teammate.canStart, let owner = teammate.owner,
                  let approval = teammate.approval else { return }
            let alert = NSAlert()
            alert.messageText = "Start a private Bedrock QA session?"
            if teammate.supervised == true {
                alert.informativeText = "Offline QA profile \(owner). The local watcher waits for in-game requests. \(teammate.joinRequirement)"
            } else {
                let mode = teammate.lumber == true ? "Tagged lumber is enabled. " : ""
                let observe = teammate.observe == true ? "Read-only watcher observations are enabled. " : ""
                alert.informativeText = "Approved offline player \(owner). \(mode)\(observe)\(teammate.joinRequirement)"
            }
            alert.addButton(withTitle: "Start Private Session")
            alert.addButton(withTitle: "Cancel")
            if alert.runModal() == .alertFirstButtonReturn { update("teammate-start:\(approval)") }
        case "teammate-stop":
            guard let teammate = snapshot?.teammate, teammate.canStop, let run = teammate.run else { return }
            update("teammate-stop:\(run)")
        case "teammate-demo":
            guard let teammate = snapshot?.teammate, teammate.canDemo == true, let run = teammate.run else { return }
            runDemo(run)
        case let pick where pick.hasPrefix("avatar:"): setAvatarPolicy(String(pick.dropFirst("avatar:".count)))
        case let pick where pick.hasPrefix("strategy:"): setStrategy(String(pick.dropFirst("strategy:".count)))
        case let pick where pick.hasPrefix("trial-mix:"): setTrialMix(String(pick.dropFirst("trial-mix:".count)))
        case "mute-toggle":
            // Each test game checks this file about once a second and sets its master volume.
            if FileManager.default.fileExists(atPath: Self.muteFlag.path) {
                try? FileManager.default.removeItem(at: Self.muteFlag)
            } else {
                FileManager.default.createFile(atPath: Self.muteFlag.path, contents: Data("1".utf8))
            }
            render()
        case "chief-toggle":
            if FileManager.default.fileExists(atPath: Self.chiefOff.path) {
                try? FileManager.default.removeItem(at: Self.chiefOff)
            } else {
                FileManager.default.createFile(atPath: Self.chiefOff.path, contents: Data("1".utf8))
            }
            render()
        default: update(command)
        }
    }

    private func update(_ command: String) {
        guard !working else { return }
        guard let script else {
            problem = "The Mushroom QA helper is unavailable."
            render()
            return
        }
        working = true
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

    private func runDemo(_ run: String) {
        guard !demoWorking, !working, let script else { return }
        demoWorking = true
        render()
        Task {
            let result = await Task.detached { Result { try Self.run("teammate-demo:\(run)", script: script) } }.value
            demoWorking = false
            if case .failure(let error) = result {
                problem = error.localizedDescription
            }
            render()
            update("snapshot")
        }
    }

    nonisolated private static func run(_ command: String, script: URL) throws -> Data {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        let action: [String]
        if command.hasPrefix("budget:") {
            action = ["budget-set", String(command.dropFirst("budget:".count))]
        } else if command.hasPrefix("teammate-start:") {
            action = ["teammate-start", String(command.dropFirst("teammate-start:".count))]
        } else if command.hasPrefix("teammate-stop:") {
            action = ["teammate-stop", String(command.dropFirst("teammate-stop:".count))]
        } else if command.hasPrefix("teammate-demo:") {
            action = ["teammate-demo", String(command.dropFirst("teammate-demo:".count))]
        } else {
            action = [command]
        }
        process.arguments = ["-B", script.path] + action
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

struct MushroomSettings: View {
    @ObservedObject var model: MushroomMenu
    @State private var budgetInput = ""

    var body: some View {
        TabView {
            general
                .tabItem { Label("General", systemImage: "gearshape") }
            chief
                .tabItem { Label("Chief of Staff", systemImage: "person.crop.circle") }
            gameplay
                .tabItem { Label("Gameplay", systemImage: "gamecontroller") }
            budget
                .tabItem { Label("Budget", systemImage: "creditcard") }
        }
        .frame(width: 505, height: 480)
    }

    private var general: some View {
        Form {
            Section("Appearance") {
                Toggle("Show menu bar icon", isOn: $model.showMenuBarIcon)
                Text("Reopen Mushroom QA from Applications to change this anytime.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Section("Multiverse") {
                let web = model.snapshot?.web
                LabeledContent("Web app", value: web?.statusLabel ?? (model.problem == nil ? "Checking…" : "Unavailable"))
                Toggle("Start Multiverse at login", isOn: Binding(
                    get: { web?.atLogin == true },
                    set: { model.run($0 ? "login-on" : "login-off") }
                ))
                .disabled(model.working || web?.available != true)
                if let problem = model.problem {
                    Text(problem).font(.caption).foregroundStyle(.secondary)
                } else if let detail = web?.detail, !detail.isEmpty {
                    Text(detail).font(.caption).foregroundStyle(.secondary)
                }
                HStack {
                    Button("Open Runner Control") { model.run("control") }
                    Spacer()
                    Button(web?.running == true ? "Stop Multiverse" : "Start Multiverse") {
                        model.run(web?.running == true ? "stop" : "start")
                    }
                    .disabled(model.working || web?.available != true)
                }
            }
            Section("QA Loop") {
                let qa = model.snapshot?.qa
                LabeledContent("Unattended testing", value: qa?.statusLabel ?? "Checking…")
                Button(qa?.enabled == true ? "Pause QA Loop" : "Start QA Loop") {
                    model.run(qa?.enabled == true ? "qa-stop" : "qa-start")
                }
                .disabled(model.working || qa?.available != true)
            }
        }
        .formStyle(.grouped)
    }

    private var chief: some View {
        Form {
            Section("Chief of Staff") {
                ForEach(MushroomMenu.chiefFields, id: \.self) { field in
                    Picker(field, selection: Binding(get: { model.chiefValue(field) },
                                                     set: { model.setChief(field, $0) })) {
                        ForEach(model.chiefChoices(field), id: \.self) { Text($0).tag($0) }
                    }
                }
                Text("Changing a setting relaunches the active chief.").font(.caption)
            }
            Section("Inference Harness") {
                Picker("Harness", selection: Binding(
                    get: { model.inferenceValue("Harness") },
                    set: { model.setInference("Harness", $0) }
                )) {
                    ForEach(model.inferenceChoices("Harness"), id: \.self) { Text($0).tag($0) }
                }
                if model.inferenceValue("Harness") != "Default" {
                    Picker("Model", selection: Binding(
                        get: { model.inferenceValue("Model") },
                        set: { model.setInference("Model", $0) }
                    )) {
                        ForEach(model.inferenceChoices("Model"), id: \.self) { Text($0).tag($0) }
                    }
                    Picker("Effort", selection: Binding(
                        get: { model.inferenceValue("Effort") },
                        set: { model.setInference("Effort", $0) }
                    )) {
                        ForEach(model.inferenceChoices("Effort"), id: \.self) { Text($0).tag($0) }
                    }
                }
                Text("Applies to Tight Loop fixers, coach/observer/incident/research advisory calls, convergence builders, and watcher slow/sleep brains.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
    }

    private var gameplay: some View {
        Form {
            Section("Strategy") {
                Picker("How fixes happen", selection: Binding(
                    get: { MushroomMenu.strategy() },
                    set: { model.setStrategy($0) }
                )) {
                    ForEach(MushroomMenu.strategies, id: \.0) { Text($0.1).tag($0.0) }
                }
                Picker("Trial mix", selection: Binding(
                    get: { MushroomMenu.trialMix() },
                    set: { model.setTrialMix($0) }
                )) {
                    ForEach(MushroomMenu.trialMixes, id: \.0) { Text($0.1).tag($0.0) }
                }
                Text("Tight loop: every finished trial is read like a person would, and a headless fixer (using the selected inference harness) fixes what a player would plainly do differently. One at a time keeps one fixer busy; whole fleet runs several in parallel, one per rung.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Section("Avatar control") {
                Picker("Who steers the test player", selection: Binding(
                    get: { MushroomMenu.avatarPolicy() },
                    set: { model.setAvatarPolicy($0) }
                )) {
                    ForEach(MushroomMenu.avatarPolicies, id: \.0) { Text($0.1).tag($0.0) }
                }
                Text("AI control can use the OpenAI API watcher, Codex or Antigravity (agy) coaching, and Jev on OpenRouter or Antigravity. The Rules controller continues when their calls are unavailable.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
    }

    private var budget: some View {
        let watcher = model.snapshot?.watcherBudget
        let input = Double(budgetInput)
        return Form {
            Section("OpenAI API watcher · this Mac") {
                LabeledContent("Today’s spend", value: watcher?.spentUsd.formatted(.currency(code: "USD")) ?? "Checking…")
                LabeledContent("Status", value: watcher?.status ?? "Checking…")
                LabeledContent("Daily limit (USD)") {
                    HStack {
                        TextField("Amount", text: $budgetInput)
                            .multilineTextAlignment(.trailing)
                            .frame(width: 84)
                        Button("Save") { model.run("budget:" + budgetInput) }
                            .disabled(model.working || watcher == nil || input == watcher?.dailyUsd
                                      || input?.isFinite != true || (input ?? -1) < 0)
                    }
                }
                if let watcher {
                    Text("Steering pauses at the daily limit. Fast looks can continue up to \(watcher.lookCeilingUsd.formatted(.currency(code: "USD"))). The ledger resets at local midnight.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if let problem = model.problem {
                    Text(problem).font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Other providers") {
                LabeledContent("Jev · OpenRouter", value: MushroomMenu.jevSpendLabel())
                LabeledContent("Codex", value: "ChatGPT plan")
                LabeledContent("Antigravity (agy)", value: "Antigravity CLI")
            }
        }
        .formStyle(.grouped)
        .onAppear { setBudgetInput(watcher?.dailyUsd) }
        .onChange(of: watcher?.dailyUsd, perform: setBudgetInput)
    }

    private func setBudgetInput(_ limit: Double?) {
        if let limit {
            budgetInput = String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), limit)
        }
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
