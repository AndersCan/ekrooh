import XCTest

/// Simulator harness against the reference app. The health-checks journey
/// (discovery, Ping, Payload Echo, Roundtrip, storage, capture) is covered by
/// simulated checks instead: e2e/health.spec.ts for the page and
/// plugins/media/plugin.test.ts for the camera-unavailable host answer.
final class IOSAppUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  #if DEBUG
  /// Forces the handoff timeout to 0s and asserts the visible timeout message
  /// renders, proving the stage diagnostic used by the main test works. The
  /// app keeps polling after the timeout (a late handoff still loads), so the
  /// test also stops polling to keep the message on screen.
  func testHandoffTimeoutMessageRenders() throws {
    let app = XCUIApplication()
    app.launchArguments = [
      "-ekroohHandoffTimeoutSeconds", "0",
      "-ekroohHandoffStopAfterTimeout", "YES",
    ]
    app.launch()
    let message = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "Worklet handoff timed out")
    ).firstMatch
    XCTAssertTrue(
      message.waitForExistence(timeout: 30),
      "Handoff timeout message did not render:\n\(app.debugDescription)"
    )
  }
  #endif
}
