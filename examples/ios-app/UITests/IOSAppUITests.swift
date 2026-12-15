import XCTest

/// Simulator harness against the reference app. The health-checks journey
/// (discovery, Ping, Payload Echo, Roundtrip, storage) is covered by the
/// simulated check e2e/health.spec.ts. The iOS side keeps only the capture
/// refusal, which the simulator answers deterministically.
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

  /// Capture on the simulator is deterministic: no camera, so the handler
  /// answers "camera unavailable" without presenting a picker. The real
  /// picker/camera success paths are physical-device verification only (#6).
  func testCaptureReportsCameraUnavailable() throws {
    let app = XCUIApplication()
    app.launch()

    let capture = app.buttons["Capture image"]
    XCTAssertTrue(
      capture.waitForExistence(timeout: 75),
      "Capture image button did not render:\n\(app.debugDescription)")
    capture.tap()

    let result = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "Media capture failed: camera unavailable")
    ).firstMatch
    XCTAssertTrue(
      result.waitForExistence(timeout: 20),
      "Camera-unavailable error did not appear:\n\(app.debugDescription)")
  }
}
