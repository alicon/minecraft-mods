import AppKit

guard CommandLine.arguments.count == 2, let pid = pid_t(CommandLine.arguments[1]),
      let game = NSRunningApplication(processIdentifier: pid),
      game.executableURL?.lastPathComponent == "java",
      NSWorkspace.shared.frontmostApplication?.processIdentifier != pid,
      game.terminate() else { exit(1) }
