import XCTest

/// End-to-end harness against the reference app: asserts the health-checks page
/// renders the merged discovery summary and that the worklet answers Storage
/// permission and the iOS-only camera path. Ping / Payload Echo / Roundtrip are
/// checked in the simulated e2e/health.spec.ts.
final class IOSAppUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  #if DEBUG
  /// Forces the handoff timeout to 0s and asserts the visible timeout message
  /// renders, proving the stage diagnostic used by the main test works. The
  /// app keeps polling after the timeout (a late handoff still loads), so the
  /// test also stops polling to keep the message on screen.
  ///
  /// Simulator-only on purpose: it still launches through XCUI, so it can hit
  /// the same "Timed out while launching application" stall seen on main
  /// (run 52891929145). It has no simulated equivalent yet; moving it to one is
  /// a follow-up. Until then a stall fails the run: no retry, no longer timeout.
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
  /// Forces a result-wait miss after a real Ping result is on screen. Checks
  /// the message names the stale line and says the expected text never
  /// rendered late.
  func testResultMissMessageNamesStaleResult() throws {
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.buttons["Ping"].waitForExistence(timeout: 75))
    invoke(app, "Ping", containing: "PING ok:", "Ping did not complete")

    var reported: [String] = []
    reportFailure = { reported.append($0) }
    defer { reportFailure = { XCTFail($0) } }
    assertResult(
      app, before: resultText(app), containing: "NEVER RENDERED", "Forced miss")

    XCTAssertEqual(reported.count, 1)
    let message = reported.first ?? ""
    XCTAssertTrue(message.contains("Forced miss after"), message)
    XCTAssertTrue(message.contains("expected text rendered late: no"), message)
    XCTAssertTrue(message.contains("PING ok:"), message)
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

    // Ping, Payload Echo and Roundtrip round-trips run in e2e/health.spec.ts.
    // A Simulator tap stalled inside XCUI's tap preparation, before the event
    // was delivered (ekrooh#688), so this test does not repeat them.

    invoke(
      app, "Storage permission", containing: "Storage permission: storage=granted",
      "Storage permission did not complete")

    // Capture on the simulator is deterministic: no camera, so the handler
    // answers "camera unavailable" without presenting a picker. The real
    // picker/camera success paths are physical-device verification only (#6).
    invoke(
      app, "Capture image", containing: "Media capture failed: camera unavailable",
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

  /// Every line examples/web/main.web.ts puts in `$lastResult`. A button's own
  /// label ("Storage permission") does not match. An error text may span lines.
  private static let resultPattern =
    "(PING|PAYLOAD|ROUNDTRIP|Storage permission|Media pick|Media capture)( ok| failed|:)(.|[\r\n])*"

  /// The reference app renders the most recent invoke outcome in a
  /// <p class="text-sm text-gray-700">. Capture that text so a failed wait
  /// names the actual result the harness observed, not only the bare
  /// "X did not complete" message. The WebView console is not captured by the
  /// iOS test runner, so the on-screen result is the only CI telemetry a
  /// WebView test exposes.
  private func resultText(_ app: XCUIApplication) -> String {
    let predicate = NSPredicate(format: "label MATCHES %@", Self.resultPattern)
    let match = app.staticTexts.matching(predicate).firstMatch
    return match.exists ? match.label : "<no result rendered>"
  }

  /// Reports a failed wait. Tests swap it out to read the message.
  var reportFailure: (String) -> Void = { XCTFail($0) }

  /// Snapshots the visible result, taps, then asserts. The snapshot lets the
  /// late-result check tell a new answer from a stale line left by an earlier
  /// invoke.
  private func invoke(
    _ app: XCUIApplication, _ button: String, containing text: String, _ message: String
  ) {
    let before = resultText(app)
    app.buttons[button].tap()
    assertResult(app, before: before, containing: text, message)
  }

  /// When the first wait misses, keep waiting up to 15s for the expected text
  /// or a result line that differs from `before`. The message then tells a late
  /// answer, a late error, and nothing rendered apart, with the total elapsed
  /// time. This is diagnosis only; it does not extend the pass budget.
  private func assertResult(
    _ app: XCUIApplication, before: String, containing text: String, _ message: String
  ) {
    let started = Date()
    if waitForResult(app, containing: text) { return }
    let expected = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", text)
    ).firstMatch
    let deadline = Date().addingTimeInterval(15)
    while Date() < deadline, !expected.exists, resultText(app) == before {
      Thread.sleep(forTimeInterval: 0.5)
    }
    let elapsed = Int(Date().timeIntervalSince(started))
    reportFailure(
      "\(message) after \(elapsed)s (expected text rendered late: \(expected.exists ? "yes" : "no")) — harness showed: \(resultText(app))\n\(app.debugDescription)")
  }
}
