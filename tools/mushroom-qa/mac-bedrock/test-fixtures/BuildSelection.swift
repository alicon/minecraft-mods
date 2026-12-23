@main @MainActor struct BuildSelectionTest {
    static func main() async throws {
        let profile = "Mushroom Expedition QA"
        let build = "1.26.65.1"
        let configured = "SELECTED BUILD, 1.26.65.1 SAVED WORLDS, 24 WORLDS"
        let other = "SELECTED BUILD, 1.26.70.3 SAVED WORLDS, 24 WORLDS"
        let installed = "Select build 1.26.65.1"
        var presses = 0
        var refreshes = 0

        try await BedrockWindow.prepareLaunch(profile: profile, build: build, profileSelected: { true }, labels: {
            refreshes += 1
            let heading = presses > 0 && refreshes >= 3 ? configured : other
            return [heading, installed]
        }, select: { help in
            precondition(help == "Select 1.26.65.1")
            presses += 1
            return true
        })
        precondition(presses == 1 && refreshes >= 3, "Verify the refreshed selection after one press")

        try await BedrockWindow.prepareLaunch(profile: profile, build: build, profileSelected: { true },
                                               labels: { [configured, installed] }, select: { _ in
            preconditionFailure("An already selected profile and build need no press")
        })

        do {
            try await BedrockWindow.prepareLaunch(profile: profile, build: build, profileSelected: { true },
                                                  labels: { [other, installed] }, select: { _ in true })
            preconditionFailure("An accepted press alone does not verify selection")
        } catch let error as Failure {
            precondition(error.message == "Blockintosh could not verify the configured retail build.")
        }

        var actions: [String] = []
        var current = "Default"
        var reads = 0
        try await BedrockWindow.prepareLaunch(profile: profile, build: build, profileSelected: {
            reads += 1
            if !actions.isEmpty && reads >= 3 { current = profile }
            return current == profile
        }, labels: {
            precondition(current == profile, "Build selection belongs to the selected profile")
            return [actions.count == 2 ? configured : other, installed]
        }, select: { help in
            actions.append(help)
            return true
        })
        precondition(actions == ["Switch to Mushroom Expedition QA", "Select 1.26.65.1"])

        for accepted in [false, true] {
            actions = []
            do {
                try await BedrockWindow.prepareLaunch(profile: profile, build: build, profileSelected: { false },
                                                       labels: { preconditionFailure("Still on Default") }, select: { help in
                    actions.append(help)
                    return accepted
                })
                preconditionFailure("A missing or unconfirmed profile must block Play")
            } catch let error as Failure {
                precondition(error.message == "Blockintosh could not verify the configured QA profile.")
                precondition(actions == ["Switch to Mushroom Expedition QA"])
            }
        }

        do {
            try await BedrockWindow.prepareLaunch(profile: profile, build: build, profileSelected: { current == profile },
                                                  labels: {
                current = "Default"
                return [configured]
            }, select: { _ in preconditionFailure("Do not repeat the switch") })
            preconditionFailure("A changed profile must block Play even with the right build")
        } catch let error as Failure {
            precondition(error.message == "Blockintosh could not verify the configured QA profile.")
        }
    }
}
