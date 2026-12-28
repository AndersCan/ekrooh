import Foundation
import UIKit
import WebKit

/// Logs in for the page and keeps it logged in. The one-time login code works once, so a page
/// that loses its session cookie is refused until the app is restarted.
///
/// WebKit holds a cookie without an end date only in its network process. iOS may end that
/// process, and nothing tells the app. So the cookie gets an end date: WebKit then has it on
/// disk too, and reads it back by itself. Writing it takes WebKit a second or two; the copy
/// here covers that on the next page load or return to the app.
///
/// WORKAROUND(ekrooh#577): the shared iOS host does not keep the session itself.
/// Ported from justus `apps/ios/app/SessionKeeper.swift`. Uses completion handlers only: iOS 14.
final class SessionKeeper: NSObject {
  private let store: WKHTTPCookieStore
  private let cookie: HTTPCookie

  private init(store: WKHTTPCookieStore, cookie: HTTPCookie) {
    self.store = store
    self.cookie = cookie
    super.init()
    NotificationCenter.default.addObserver(
      self, selector: #selector(returnedToApp), name: UIApplication.willEnterForegroundNotification,
      object: nil)
  }

  /// Uses up the login code, then stores the session cookie in `store` and deletes older session
  /// cookies. Calls `completion` on the main queue: `nil` when the backend gave no session.
  static func start(
    store: WKHTTPCookieStore, origin: URL, code: String,
    completion: @escaping (SessionKeeper?) -> Void
  ) {
    logIn(origin: origin, code: code) { cookie in
      DispatchQueue.main.async {
        guard let cookie else { return completion(nil) }
        let keeper = SessionKeeper(store: store, cookie: cookie)
        // First: until WebKit's network process runs, it says that there are no cookies.
        store.setCookie(cookie) {
          store.getAllCookies { stored in
            for old in oldSessionCookies(stored: stored, current: cookie) {
              store.delete(old)
            }
            completion(keeper)
          }
        }
      }
    }
  }

  /// Gives WebKit the cookie again, also when it still has it. Call on the main queue.
  func putCookie(done: @escaping () -> Void) {
    store.setCookie(cookie, completionHandler: done)
  }

  @objc private func returnedToApp() {
    putCookie(done: {})
  }

  /// Trades the one-time login code for the session cookie. `nil` when the backend refuses it.
  ///
  /// It waits as long as the backend needs. The code is used up as soon as the backend reads it,
  /// so giving up on a slow answer loses the session. The page comes from the same backend.
  private static func logIn(origin: URL, code: String, completion: @escaping (HTTPCookie?) -> Void) {
    let noLimit = TimeInterval(Int32.max)
    var request = URLRequest(url: origin.appendingPathComponent("login"), timeoutInterval: noLimit)
    request.httpMethod = "POST"
    request.httpBody = Data(code.utf8)
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = noLimit
    // The backend is in this app: a proxy set on the phone must not see the code.
    configuration.connectionProxyDictionary = [:]
    let session = URLSession(configuration: configuration)
    session.dataTask(with: request) { _, answer, error in
      session.finishTasksAndInvalidate()
      if let error {
        BareHostLogger.log("Could not log in for the page: \(error.localizedDescription)")
        return completion(nil)
      }
      let headers = (answer as? HTTPURLResponse)?.allHeaderFields as? [String: String] ?? [:]
      completion(lastingSessionCookie(headers: headers, origin: origin, now: Date()))
    }.resume()
  }
}

extension BareHandoff {
  /// The bootstrap as a document-start, main-frame-only user script. `appLoggedIn`: the app holds
  /// the session, so the page gets `{}` and no code.
  func pageUserScript(appLoggedIn: Bool) -> WKUserScript {
    WKUserScript(
      source: pageScriptSource(payload: pageBootstrap(code: bootstrap, appLoggedIn: appLoggedIn)),
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true
    )
  }
}

/// The backend's cookie name is this and the port it listens on.
private let sessionCookiePrefix = "bare_session_"

/// Longer than an app stays in memory; the backend forgets the session when the app ends.
private let sessionCookieLifetime: TimeInterval = 365 * 24 * 60 * 60

/// The session cookie from the backend's answer to a login, with an end date.
func lastingSessionCookie(headers: [String: String], origin: URL, now: Date) -> HTTPCookie? {
  let sent = HTTPCookie.cookies(withResponseHeaderFields: headers, for: origin)
  guard var properties = sent.first(where: { $0.name.hasPrefix(sessionCookiePrefix) })?.properties else { return nil }
  properties[.discard] = nil
  properties[.expires] = now.addingTimeInterval(sessionCookieLifetime)
  return HTTPCookie(properties: properties)
}

/// The page gets the one-time login code only when the app itself has not logged in.
func pageBootstrap(code: String, appLoggedIn: Bool) -> [String: String] {
  appLoggedIn ? [:] : ["bootstrap": code]
}

/// Session cookies of earlier app starts. Each start has its own port and session.
func oldSessionCookies(stored: [HTTPCookie], current: HTTPCookie) -> [HTTPCookie] {
  stored.filter { $0.name.hasPrefix(sessionCookiePrefix) && $0.name != current.name }
}
