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

  // MARK: - Login and the cookie in WebKit's store

  func testTheLoginTimesOutAfterThirtySeconds() {
    let configuration = SessionKeeper.loginConfiguration()
    XCTAssertEqual(30, configuration.timeoutIntervalForRequest)
    XCTAssertEqual(30, configuration.timeoutIntervalForResource)
    XCTAssertEqual([:], configuration.connectionProxyDictionary ?? [:])
  }

  func testASuccessfulLoginKeepsTheSessionCookieInTheStore() throws {
    LoginStub.reply = .session
    let store = WKWebsiteDataStore.nonPersistent().httpCookieStore
    let keeper = startKeeper(store: store)
    XCTAssertNotNil(keeper)
    let stored = try XCTUnwrap(storedCookies(store).first { $0.name == "bare_session_49233" })
    XCTAssertTrue(stored.isHTTPOnly)
    XCTAssertNotNil(stored.expiresDate)
    XCTAssertFalse(stored.isSessionOnly)
    withExtendedLifetime(keeper) {}
  }

  func testAFailedLoginGivesNoKeeperAndNoCookie() {
    for reply in [LoginStub.Reply.failure, .noSession, .silence] {
      LoginStub.reply = reply
      let store = WKWebsiteDataStore.nonPersistent().httpCookieStore
      XCTAssertNil(startKeeper(store: store), "\(reply)")
      XCTAssertFalse(
        storedCookies(store).contains { $0.name.hasPrefix("bare_session_") }, "\(reply)")
    }
  }

  func testTheCookieIsPutBackWhenTheAppReturnsToTheForeground() throws {
    LoginStub.reply = .session
    let store = WKWebsiteDataStore.nonPersistent().httpCookieStore
    let keeper = try XCTUnwrap(startKeeper(store: store))
    let cookie = try XCTUnwrap(storedCookies(store).first { $0.name == "bare_session_49233" })
    deleteCookie(cookie, from: store)
    XCTAssertFalse(storedCookies(store).contains { $0.name == "bare_session_49233" })

    NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
    XCTAssertTrue(storedCookies(store).contains { $0.name == "bare_session_49233" })
    withExtendedLifetime(keeper) {}
  }

  func testPutCookieGivesTheCookieBackToTheStore() throws {
    LoginStub.reply = .session
    let store = WKWebsiteDataStore.nonPersistent().httpCookieStore
    let keeper = try XCTUnwrap(startKeeper(store: store))
    let cookie = try XCTUnwrap(storedCookies(store).first { $0.name == "bare_session_49233" })
    deleteCookie(cookie, from: store)

    let done = expectation(description: "put back")
    keeper.putCookie { done.fulfill() }
    wait(for: [done], timeout: 5)
    XCTAssertTrue(storedCookies(store).contains { $0.name == "bare_session_49233" })
  }

  // MARK: - Which navigation gets the cookie first

  func testOnlyTheAppsOwnMainFrameLoadGetsTheCookieFirst() throws {
    let handoff = try XCTUnwrap(BareHandoff.parse(Data(handoffJSON.utf8)))
    let policy = BareNavigationPolicy(handoff: handoff)
    let app = URL(string: "http://127.0.0.1:49233/index.html")!
    let foreign = URL(string: "https://example.com/")!
    XCTAssertTrue(
      needsSessionCookieBeforeLoad(decision: .allow, isMainFrame: true, url: app, policy: policy))
    XCTAssertFalse(
      needsSessionCookieBeforeLoad(decision: .allow, isMainFrame: false, url: app, policy: policy))
    XCTAssertFalse(
      needsSessionCookieBeforeLoad(
        decision: .allow, isMainFrame: true, url: foreign, policy: policy))
    XCTAssertFalse(
      needsSessionCookieBeforeLoad(decision: .cancel, isMainFrame: true, url: app, policy: policy))
    XCTAssertFalse(
      needsSessionCookieBeforeLoad(decision: .allow, isMainFrame: true, url: nil, policy: policy))
  }

  // MARK: - Helpers

  /// A session configuration whose `/login` answers come from `LoginStub`, with a short limit.
  private func stubbedConfiguration() -> URLSessionConfiguration {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [LoginStub.self]
    configuration.timeoutIntervalForRequest = 0.5
    configuration.timeoutIntervalForResource = 0.5
    return configuration
  }

  private func startKeeper(store: WKHTTPCookieStore) -> SessionKeeper? {
    var keeper: SessionKeeper?
    let done = expectation(description: "start")
    SessionKeeper.start(
      store: store, origin: origin, code: "abc-_9XYZ", configuration: stubbedConfiguration()
    ) { started in
      keeper = started
      done.fulfill()
    }
    wait(for: [done], timeout: 10)
    return keeper
  }

  private func storedCookies(_ store: WKHTTPCookieStore) -> [HTTPCookie] {
    var cookies: [HTTPCookie] = []
    let done = expectation(description: "cookies")
    store.getAllCookies { found in
      cookies = found
      done.fulfill()
    }
    wait(for: [done], timeout: 5)
    return cookies
  }

  private func deleteCookie(_ cookie: HTTPCookie, from store: WKHTTPCookieStore) {
    let done = expectation(description: "deleted")
    store.delete(cookie) { done.fulfill() }
    wait(for: [done], timeout: 5)
  }
}

/// Answers the app's `/login` request as each test says. Tests run one at a time.
private final class LoginStub: URLProtocol {
  enum Reply { case session, noSession, failure, silence }
  static var reply = Reply.session

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    switch LoginStub.reply {
    case .failure:
      client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
    case .silence:
      break
    case .session, .noSession:
      let headers =
        LoginStub.reply == .session
        ? ["Set-Cookie": "bare_session_49233=token; Path=/; HttpOnly"] : [String: String]()
      let response = HTTPURLResponse(
        url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocolDidFinishLoading(self)
    }
  }

  override func stopLoading() {}
}
