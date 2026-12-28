import XCTest

final class ReloadUITests: XCTestCase {
  private func renderTs() throws -> (path: String, source: String) {
    let path = try XCTUnwrap(ProcessInfo.processInfo.environment["VOTE_RENDER_TS"])
    return (path, try String(contentsOfFile: path, encoding: .utf8))
  }

  /// With `npm run dev` running, the debug app shows the page from Vite. Edit
  /// src/render.ts before launch: only Vite can show the edited label. Vote,
  /// edit it back, and the page reloads with the vote kept.
  func testSavingRenderTsReloadsTheSimulator() throws {
    continueAfterFailure = false
    let (path, original) = try renderTs()
    let before = "`${option.label} (${option.votes})`"
    let edited = "`${option.label} [${option.votes}]`"
    XCTAssertTrue(original.contains(before), "render.ts has no button label to edit")
    addTeardownBlock { try? original.write(toFile: path, atomically: true, encoding: .utf8) }

    try original.replacingOccurrences(of: before, with: edited)
      .write(toFile: path, atomically: true, encoding: .utf8)
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.buttons["Tea [0]"].waitForExistence(timeout: 90), app.debugDescription)
    app.buttons["Tea [0]"].tap()
    XCTAssertTrue(app.buttons["Tea [1]"].waitForExistence(timeout: 15), app.debugDescription)

    try original.write(toFile: path, atomically: true, encoding: .utf8)
    XCTAssertTrue(app.buttons["Tea (1)"].waitForExistence(timeout: 20), app.debugDescription)
  }

  /// With the dev server stopped, the app loads the bundled page through the
  /// shared BareHost. Tapping Tea adds one vote. Storage may already hold votes
  /// from the reload test, so the count is read first.
  func testBundledPageCountsAVote() throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launch()
    let tea = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Tea (")).firstMatch
    XCTAssertTrue(tea.waitForExistence(timeout: 90), app.debugDescription)
    let before = Int(tea.label.dropFirst("Tea (".count).dropLast()) ?? -1
    XCTAssertGreaterThanOrEqual(before, 0, "unexpected label: \(tea.label)")
    tea.tap()
    XCTAssertTrue(
      app.buttons["Tea (\(before + 1))"].waitForExistence(timeout: 15), app.debugDescription)
  }

  /// A debug build forced onto the handoff timeout (0.5 s, far shorter than the
  /// worklet's boot) must render the timeout message instead of a blank page.
  func testHandoffTimeoutRendersMessage() throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments += ["-ekroohHandoffTimeoutSeconds", "0.5"]
    app.launch()
    let message = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "Worklet handoff timed out")
    ).firstMatch
    XCTAssertTrue(message.waitForExistence(timeout: 30), app.debugDescription)
  }
}
