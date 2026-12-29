import XCTest

/// End-to-end harness against the reference app: asserts the health-checks page
/// renders the merged discovery summary and that the worklet round-trips Ping /
/// Payload Echo / Roundtrip / Storage permission exactly like on Android.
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
      message.waitForExistence(timeout: 75),
      "Handoff timeout message did not render:\n\(app.debugDescription)"
    )
  }
  #endif

  func testHealthChecksPageEndToEnd() throws {
    let app = XCUIApplication()
    app.launch()

    let discovery = app.staticTexts.matching(
      NSPredicate(
        format: "label CONTAINS %@",
        "Discovery v1: 5 plugin(s) — core.health, core.discovery, core.permissions, vendor.media, core.logs"
      )
    ).firstMatch
    // Budget: worklet handoff (45s in BareRuntime) + page load + discovery.
    if !discovery.waitForExistence(timeout: 75) {
      XCTFail("\(stalledStage(app)):\n\(app.debugDescription)")
    }

    XCTAssertTrue(app.buttons["Ping"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["Payload Echo"].exists)
    XCTAssertTrue(app.buttons["Roundtrip"].exists)
    XCTAssertTrue(app.buttons["Storage permission"].exists)
    XCTAssertTrue(app.buttons["Pick image"].exists)
    XCTAssertTrue(app.buttons["Capture image"].exists)

    app.buttons["Ping"].tap()
    assertResult(app, containing: "PING ok:", "Ping did not complete")

    app.buttons["Payload Echo"].tap()
    assertResult(app, containing: "PAYLOAD ok:", "Payload Echo did not complete")

    app.buttons["Roundtrip"].tap()
    assertResult(app, containing: "ROUNDTRIP ok:", "Roundtrip did not complete")

    app.buttons["Storage permission"].tap()
    assertResult(
      app, containing: "Storage permission: storage=granted",
      "Storage permission did not complete")

    // Capture on the simulator is deterministic: no camera, so the handler
    // answers "camera unavailable" without presenting a picker. The real
    // picker/camera success paths are physical-device verification only (#6).
    app.buttons["Capture image"].tap()
    assertResult(
      app, containing: "Media capture failed: camera unavailable",
      "Camera-unavailable error did not appear")
  }

  /// Names the stage that stalled: worklet handoff, page render, or discovery.
  private func stalledStage(_ app: XCUIApplication) -> String {
    if app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "Worklet handoff timed out")
    ).firstMatch.exists {
      return "Stalled at worklet handoff (loopback server never wrote handoff.json)"
    }
    if app.buttons["Ping"].exists {
      return "Stalled at discovery (page rendered but summary missing)"
    }
    return "Stalled at page load (WebView rendered no content)"
  }

  private func waitForResult(_ app: XCUIApplication, containing text: String)
    -> Bool
  {
    let predicate = NSPredicate(format: "label CONTAINS %@", text)
    let element = app.staticTexts.matching(predicate).firstMatch
    return element.waitForExistence(timeout: 20)
  }

  /// The reference app renders the most recent invoke outcome in a
  /// <p class="text-sm text-gray-700">. Capture that text so a failed wait
  /// names the actual result the harness observed, not only the bare
  /// "X did not complete" message. The WebView console is not captured by the
  /// iOS test runner, so the on-screen result is the only CI telemetry a
  /// WebView test exposes.
  private func resultText(_ app: XCUIApplication) -> String {
    let predicate = NSPredicate(format: "label MATCHES %@", ".*(ok:|failed:).*")
    let match = app.staticTexts.matching(predicate).firstMatch
    return match.exists ? match.label : "<no result rendered>"
  }

  /// When the first wait misses, keep waiting up to 15s for any result line.
  /// The message then tells a late answer (expected text appeared after the
  /// 20s budget), a late error, and nothing rendered apart, with the total
  /// elapsed time. This is diagnosis only; it does not extend the pass budget.
  private func assertResult(
    _ app: XCUIApplication, containing text: String, _ message: String
  ) {
    let started = Date()
    if waitForResult(app, containing: text) { return }
    let anyResult = NSPredicate(format: "label MATCHES %@", ".*(ok:|failed:).*")
    _ = app.staticTexts.matching(anyResult).firstMatch.waitForExistence(timeout: 15)
    let elapsed = Int(Date().timeIntervalSince(started))
    let late = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", text)
    ).firstMatch.exists
    XCTFail(
      "\(message) after \(elapsed)s (expected text rendered late: \(late ? "yes" : "no")) — harness showed: \(resultText(app))\n\(app.debugDescription)")
  }
}
