import Foundation
import XCTest
@testable import BareHost

/// The session cookie the app keeps in WebKit's store, and the page script that tells the page
/// whether the app holds the session (ekrooh#577).
final class SessionKeeperTest: XCTestCase {
  private let origin = URL(string: "http://127.0.0.1:49233")!
  private let now = Date(timeIntervalSince1970: 1_000_000)
  private let oneYear: TimeInterval = 365 * 24 * 60 * 60
  private let handoffJSON = #"{"origin":"http://127.0.0.1:49233","port":49233,"bootstrap":"abc-_9XYZ"}"#

  private func cookie(_ name: String) throws -> HTTPCookie {
    try XCTUnwrap(HTTPCookie(properties: [
      .domain: "127.0.0.1", .path: "/", .name: name, .value: "token",
    ]))
  }

  func testTheSessionCookieKeepsHttpOnlyAndGetsAnEndDate() throws {
    let headers = ["Set-Cookie": "bare_session_49233=token; Path=/; HttpOnly"]
    let cookie = try XCTUnwrap(lastingSessionCookie(headers: headers, origin: origin, now: now))
    XCTAssertEqual("bare_session_49233", cookie.name)
    XCTAssertTrue(cookie.isHTTPOnly)
    XCTAssertFalse(cookie.isSessionOnly)
    let end = try XCTUnwrap(cookie.expiresDate).timeIntervalSince1970
    XCTAssertEqual(now.addingTimeInterval(oneYear).timeIntervalSince1970, end, accuracy: 1)
  }

  func testNoSessionCookieInTheAnswerIsNil() {
    XCTAssertNil(lastingSessionCookie(headers: [:], origin: origin, now: now))
    let other = ["Set-Cookie": "theme=dark; Path=/"]
    XCTAssertNil(lastingSessionCookie(headers: other, origin: origin, now: now))
  }

  func testOlderSessionCookiesAreDeletedAndTheCurrentOneIsKept() throws {
    let current = try cookie("bare_session_49233")
    let older = try cookie("bare_session_49100")
    let oldest = try cookie("bare_session_48000")
    let theme = try cookie("theme")
    let stored = [older, theme, current, oldest]
    let names = oldSessionCookies(stored: stored, current: current).map(\.name)
    XCTAssertEqual(["bare_session_49100", "bare_session_48000"], names)
  }

  func testThePageGetsTheCodeOnlyWhenTheAppHasNoSession() throws {
    let handoff = try XCTUnwrap(BareHandoff.parse(Data(handoffJSON.utf8)))
    XCTAssertEqual(
      [:], pageBootstrap(code: "abc-_9XYZ", appLoggedIn: true))
    XCTAssertEqual(
      ["bootstrap": "abc-_9XYZ"], pageBootstrap(code: "abc-_9XYZ", appLoggedIn: false))

    let loggedIn = handoff.pageUserScript(appLoggedIn: true)
    XCTAssertTrue(loggedIn.source.contains("window.__ekrooh = {};"), loggedIn.source)
    XCTAssertFalse(loggedIn.source.contains("abc-_9XYZ"))

    let failed = handoff.pageUserScript(appLoggedIn: false)
    XCTAssertTrue(
      failed.source.contains(#"window.__ekrooh = {"bootstrap":"abc-_9XYZ"};"#), failed.source)
    for script in [loggedIn, failed] {
      XCTAssertTrue(script.isForMainFrameOnly)
      XCTAssertEqual(.atDocumentStart, script.injectionTime)
      XCTAssertTrue(script.source.hasPrefix(#"if (location.origin === "http://127.0.0.1:49233")"#))
    }
  }
}
