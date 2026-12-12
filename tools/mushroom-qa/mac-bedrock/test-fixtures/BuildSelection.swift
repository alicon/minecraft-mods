@main @MainActor struct BuildSelectionTest {
    static func main() async throws {
        let build = "1.26.65.1"
        let configured = "SELECTED BUILD, 1.26.65.1 SAVED WORLDS, 24 WORLDS"
        let other = "SELECTED BUILD, 1.26.70.3 SAVED WORLDS, 24 WORLDS"
        let installed = "Select build 1.26.65.1"
        var presses = 0
        var refreshes = 0

        try await BedrockWindow.ensureSelectedBuild(build, labels: {
            refreshes += 1
            let heading = presses > 0 && refreshes >= 3 ? configured : other
            return [heading, installed]
        }, select: { help in
            precondition(help == "Select 1.26.65.1")
            presses += 1
            return true
        })
        precondition(presses == 1 && refreshes >= 3, "Verify the refreshed selection after one press")

        try await BedrockWindow.ensureSelectedBuild(build, labels: { [configured, installed] }, select: { _ in
            preconditionFailure("An already selected build needs no press")
        })

        do {
            try await BedrockWindow.ensureSelectedBuild(build, labels: { [other, installed] }, select: { _ in true })
            preconditionFailure("An accepted press alone does not verify selection")
        } catch let error as Failure {
            precondition(error.message == "Blockintosh could not verify the configured retail build.")
        }
    }
}
